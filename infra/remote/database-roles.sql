create role :"owner" login password :'owner_password';
alter database :"DBNAME" owner to :"owner";
alter schema public owner to :"owner";
revoke create on schema public from public;
revoke connect on database :"DBNAME" from public;
grant connect on database :"DBNAME" to :"owner";
\if :{?runtime}
create role :"runtime" login password :'runtime_password';
grant connect on database :"DBNAME" to :"runtime";
\endif
