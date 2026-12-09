import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { REMOTE_CHAT_MAX_BYTES, REMOTE_DISPATCH_MAX_BYTES, RUNNER_RESULT_MAX_BYTES } from '@pi-kit/remote-protocol';
import { json } from 'express';
import { existsSync } from 'node:fs';
import type { Server } from 'node:https';
import { resolve } from 'node:path';
import { CloudDatabase } from '../database/cloud-database';
import { RelayLease } from '../database/relay-lease';
import { ConnectorGateway } from '../hosts/connector.gateway';
import { HostConnectionsService } from '../hosts/host-connections.service';
import { RemoteAccessService } from '../identity/access.service';
import { RemoteOidcService } from '../identity/oidc.service';
import { WorkbenchService } from '../threads/workbench.service';
import { AppModule } from './app.module';
import { ClientIndex } from './client-index';
import type { CloudConfig } from './cloud-config';

export class CloudRelay {
  private app?: NestExpressApplication;
  private lease?: RelayLease;
  private closing = false;

  constructor(private readonly config: CloudConfig) {}

  async start(): Promise<void> {
    const connectorKey = this.config.connectorKey;
    const port = this.config.port;
    const app = await NestFactory.create<NestExpressApplication>(AppModule, {
      httpsOptions: this.config.tls,
      bodyParser: false,
    });
    this.app = app;
    try {
      const database = this.config.database;
      if (database) {
        this.lease = await RelayLease.acquire(database, () => {
          console.error('Cloud relay lost ownership of the team database.');
          process.exitCode = 1;
          this.shutdown();
        });
      }
      await app.get(CloudDatabase).connect();
      if (this.stopped) return;
      const oidc = app.get(RemoteOidcService);
      await app.get(RemoteAccessService).hydrate((principal) => oidc.restore(principal));
      if (this.stopped) return;
      app.use('/api/remote/runners', json({ limit: RUNNER_RESULT_MAX_BYTES }));
      app.use(/^\/api\/remote\/hosts\/[^/]+\/command$/, json({ limit: REMOTE_CHAT_MAX_BYTES }));
      app.use('/api/remote/workbench', json({ limit: REMOTE_CHAT_MAX_BYTES }));
      app.use(/^\/api\/remote\/cloud\/hosts\/[^/]+\/session-archive$/, json({ limit: REMOTE_CHAT_MAX_BYTES }));
      app.useBodyParser('json', { limit: REMOTE_DISPATCH_MAX_BYTES });
      app.enableCors({
        origin: ['capacitor://localhost', 'https://localhost'],
        allowedHeaders: ['Authorization', 'Content-Type'],
      });
      const proxies = this.config.trustedProxies;
      if (proxies.length) app.set('trust proxy', proxies);
      const workbench = this.config.workbenchDirectory;
      if (existsSync(resolve(workbench, 'index.html'))) {
        app.get(HostConnectionsService).enableWorkbench();
        app.useStaticAssets(workbench, { prefix: WorkbenchService.ASSETS, index: false });
      }
      app.useStaticAssets(this.config.webDirectory, { setHeaders: ClientIndex.protect });
      app.use(ClientIndex.fallback(this.config.webDirectory));
      app.get(ConnectorGateway).attach(app.getHttpServer() as Server, connectorKey);
      process.once('SIGINT', this.shutdown);
      process.once('SIGTERM', this.shutdown);
      await app.listen(port, this.config.bind);
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  private get stopped(): boolean {
    return this.closing || (!!this.lease && !this.lease.isOwned());
  }

  private readonly shutdown = (): void => {
    void this.close().catch(() => {
      process.exitCode = 1;
    });
  };

  private async close(): Promise<void> {
    const app = this.app;
    if (this.closing || !app) return;
    this.closing = true;
    app.get(ConnectorGateway).close();
    (app.getHttpServer() as Server).closeAllConnections();
    try {
      await app.close();
    } finally {
      await this.lease?.release();
    }
  }
}
