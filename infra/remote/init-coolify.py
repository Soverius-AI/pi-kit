#!/usr/bin/env python3
"""Create private host files for the Coolify Cloud stack without replacing existing secrets."""

import argparse
import json
import os
from pathlib import Path
import secrets
from string import Template
import subprocess
import tempfile

SERVICES = {"relay": "pi-kit-cloud.internal", "keycloak": "pi-kit-identity.internal"}
DATABASES = ("cloud-database", "identity-database")


def directory(path, uid=0):
    path.mkdir(parents=True, exist_ok=True)
    os.chown(path, uid, uid)
    path.chmod(0o700)


def stage(path, value, uid):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as file:
        temporary = Path(file.name)
        file.write(value + "\n")
    os.chown(temporary, uid, uid)
    return temporary


def install(path, value, uid=0):
    if path.exists():
        return path.read_text().strip()
    temporary = stage(path, value, uid)
    try:
        path.hardlink_to(temporary)
    except FileExistsError:
        pass
    finally:
        temporary.unlink()
    return path.read_text().strip()


def shared(name):
    return (Path(__file__).resolve().parent / name).read_text().strip()


def openssl(*command):
    return subprocess.run(["openssl", *map(str, command)], check=True, capture_output=True, text=True).stdout


def expiry(cert):
    return openssl("x509", "-noout", "-enddate", "-in", cert).strip().removeprefix("notAfter=")


def issue(path, name, ca, issuer_key, uid):
    key, cert = path / "key.pem", path / "cert.pem"
    with tempfile.TemporaryDirectory() as temporary:
        work = Path(temporary)
        extensions = work / "extensions"
        extensions.write_text(f"subjectAltName=DNS:{name}\nextendedKeyUsage=serverAuth\n")
        if key.exists():
            openssl("req", "-new", "-key", key, "-subj", f"/CN={name}", "-out", work / "csr")
        else:
            openssl("req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj", f"/CN={name}",
                    "-keyout", work / "key", "-out", work / "csr")
            install(key, (work / "key").read_text().strip(), uid)
        openssl("x509", "-req", "-in", work / "csr", "-CA", ca, "-CAkey", issuer_key,
                "-CAcreateserial", "-days", 825, "-extfile", extensions, "-out", work / "cert")
        stage(cert, (work / "cert").read_text().strip(), uid).replace(cert)


def provision_tls(path, name, ca, issuer_key, uid, renew=False):
    key, cert = path / "key.pem", path / "cert.pem"
    if renew and not key.exists():
        raise SystemExit(f"{key} is missing. Run without --renew to provision this host first.")
    directory(path, uid)
    if renew or not key.exists() or not cert.exists():
        issue(path, name, ca, issuer_key, uid)
    openssl("verify", "-CAfile", ca, "-verify_hostname", name, cert)
    print(f"{name}: certificate valid until {expiry(cert)}.")


def renew(root, domain, ca, issuer_key):
    stored = root / "domain"
    if not stored.exists() or not ca.exists() or not issuer_key.exists():
        raise SystemExit("There is no provisioned Cloud host to renew. Run without --renew first.")
    if stored.read_text().strip() != domain:
        raise SystemExit("The existing Cloud hostname differs from the requested hostname.")
    for service, hostname in SERVICES.items():
        provision_tls(root / service / "tls", hostname, ca, issuer_key, 1000, renew=True)
    for name in DATABASES:
        provision_tls(root / name, name, ca, issuer_key, 70, renew=True)
    print(f"Deployment CA valid until {expiry(ca)}.")
    print("Restart the relay, Keycloak and both databases so they load the new certificates.")


def provision_database(root, name, ca, issuer_key, **roles):
    path = root / name
    provision_tls(path, name, ca, issuer_key, 70)
    install(path / "admin-password", secrets.token_urlsafe(32), 70)
    passwords = {role: install(path / role, secrets.token_urlsafe(32), 70) for role in roles.values()}
    install(path / "pg_hba.conf", shared("pg_hba.conf"), 70)
    install(path / "database-roles.sql", shared("database-roles.sql"), 70)
    script = [
        line
        for variable, role in roles.items()
        for line in (f"\\set {variable} {role}", f"\\set {variable}_password `cat /run/pi-kit/{role}`")
    ]
    install(path / "init.sql", "\n".join([*script, "\\include /run/pi-kit/database-roles.sql"]), 70)
    return passwords


def configure_realm(directory_path, domain, secret, registration_enabled):
    realm = {
        "realm": "pi-kit",
        "displayName": "pi-kit Cloud",
        "loginTheme": "pi-kit-cloud",
        "accountTheme": "pi-kit-cloud",
        "enabled": True,
        "sslRequired": "external",
        "registrationAllowed": registration_enabled,
        "registrationEmailAsUsername": registration_enabled,
        "duplicateEmailsAllowed": False,
        "verifyEmail": True,
        "bruteForceProtected": True,
        "webAuthnPolicyPasswordlessRpEntityName": "pi-kit Cloud",
        "webAuthnPolicyPasswordlessRpId": domain,
        "webAuthnPolicyPasswordlessRequireResidentKey": "Yes",
        "webAuthnPolicyPasswordlessUserVerificationRequirement": "required",
        "webAuthnPolicyPasswordlessPasskeysEnabled": True,
        "groups": [{"name": "Cloud members"}, {"name": "Cloud team creators"}],
        "clients": [{
            "clientId": "pi-kit-remote",
            "enabled": True,
            "publicClient": False,
            "baseUrl": f"https://{domain}/",
            "secret": secret,
            "standardFlowEnabled": True,
            "directAccessGrantsEnabled": False,
            "serviceAccountsEnabled": True,
            "redirectUris": [f"https://{domain}/api/remote/auth/callback"],
            "attributes": {"pkce.code.challenge.method": "S256"},
            "protocolMappers": [{
                "name": "Cloud groups",
                "protocol": "openid-connect",
                "protocolMapper": "oidc-group-membership-mapper",
                "config": {"full.path": "true", "id.token.claim": "true", "claim.name": "groups"},
            }],
        }],
        "users": [{
            "username": "service-account-pi-kit-remote",
            "enabled": True,
            "serviceAccountClientId": "pi-kit-remote",
            "clientRoles": {"realm-management": ["manage-users"]},
        }],
    }
    if registration_enabled:
        realm["defaultGroups"] = ["/Cloud members", "/Cloud team creators"]
    directory(directory_path, 1000)
    install(directory_path / "pi-kit-realm.json", json.dumps(realm, indent=2), 1000)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path("/data/pi-kit-cloud"))
    parser.add_argument("--domain", required=True, help="Public host name of this Cloud deployment")
    parser.add_argument("--enable-registration", action="store_true", help="Allow sign-up in a newly provisioned realm")
    parser.add_argument("--renew", action="store_true",
                        help="Reissue the internal certificates from the existing CA and change nothing else")
    arguments = parser.parse_args()
    root = arguments.root
    os.umask(0o077)
    pki = root / "pki"
    ca, issuer_key = pki / "ca.pem", pki / "ca.key"
    if arguments.renew:
        renew(root, arguments.domain, ca, issuer_key)
        return
    directory(root)
    if install(root / "domain", arguments.domain) != arguments.domain:
        raise SystemExit("The existing Cloud hostname differs from the requested hostname.")
    directory(pki)
    if not ca.exists() and not issuer_key.exists():
        openssl("req", "-new", "-x509", "-newkey", "rsa:3072", "-nodes", "-days", 3650,
                "-subj", "/CN=pi-kit Cloud deployment CA", "-keyout", issuer_key, "-out", ca)

    for name in ("relay", "keycloak", "migration"):
        directory(root / name, 1000)
    for service, hostname in SERVICES.items():
        provision_tls(root / service / "tls", hostname, ca, issuer_key, 1000)
        install(root / service / "tls" / "ca.pem", ca.read_text().strip(), 1000)
        directory(root / service / "secrets", 1000)

    cloud = provision_database(root, "cloud-database", ca, issuer_key, owner="remote_migrator", runtime="remote_runtime")
    identity = provision_database(root, "identity-database", ca, issuer_key, owner="keycloak_app")
    relay = root / "relay" / "secrets"
    install(relay / "connector-key", secrets.token_urlsafe(32), 1000)
    install(relay / "team-keyring", json.dumps({"active": "initial", "keys": {"initial": secrets.token_urlsafe(32)}}), 1000)
    client_secret = install(relay / "oidc-client-secret", secrets.token_urlsafe(32), 1000)
    install(relay / "database-url", f"postgresql://remote_runtime:{cloud['remote_runtime']}@cloud-database:5432/remote", 1000)
    install(root / "migration" / "migration-url",
            f"postgresql://remote_migrator:{cloud['remote_migrator']}@cloud-database:5432/remote", 1000)
    install(root / "migration" / "ca.pem", ca.read_text().strip(), 1000)
    install(root / "keycloak" / "secrets" / "admin-password", secrets.token_urlsafe(32), 1000)
    install(root / "keycloak" / "secrets" / "database-password", identity["keycloak_app"], 1000)
    directory(root / "keycloak" / "themes", 1000)
    configure_realm(root / "keycloak" / "import", arguments.domain, client_secret, arguments.enable_registration)
    directory(root / "proxy")
    proxy = root / "proxy" / "pi-kit-cloud.yaml"
    install(proxy, Template(shared("traefik.coolify.yaml")).substitute(PI_KIT_CLOUD_DOMAIN=arguments.domain))
    print(f"Deployment CA valid until {expiry(ca)}.")
    print("Cloud host storage, database roles, Keycloak realm and certificates are ready.")
    print(f"Add {proxy} to the proxy's dynamic configuration.")


if __name__ == "__main__":
    main()
