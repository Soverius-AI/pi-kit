ALTER TABLE "remote_usage_operation" DROP CONSTRAINT "remote_usage_operation_source_check";--> statement-breakpoint
ALTER TABLE "remote_usage_operation" DROP CONSTRAINT "remote_usage_operation_check";--> statement-breakpoint
CREATE UNIQUE INDEX "remote_usage_local_run" ON "remote_usage_operation" USING btree ("team_id","operation_id") WHERE "remote_usage_operation"."source" = 'local';--> statement-breakpoint
ALTER TABLE "remote_usage_operation" ADD CONSTRAINT "remote_usage_operation_source_check" CHECK ("remote_usage_operation"."source" in ('interactive', 'runner', 'local'));--> statement-breakpoint
ALTER TABLE "remote_usage_operation" ADD CONSTRAINT "remote_usage_operation_check" CHECK (("remote_usage_operation"."source" = 'interactive' and "remote_usage_operation"."host_id" is not null and "remote_usage_operation"."thread_id" is not null
        and "remote_usage_operation"."operation_id" is not null and "remote_usage_operation"."job_id" is null and "remote_usage_operation"."attempt" is null)
      or ("remote_usage_operation"."source" = 'local' and "remote_usage_operation"."host_id" is not null and "remote_usage_operation"."thread_id" is null
        and "remote_usage_operation"."operation_id" is not null and "remote_usage_operation"."job_id" is null and "remote_usage_operation"."attempt" is null)
      or ("remote_usage_operation"."source" = 'runner' and "remote_usage_operation"."job_id" is not null and "remote_usage_operation"."attempt" is not null
        and "remote_usage_operation"."host_id" is null and "remote_usage_operation"."thread_id" is null and "remote_usage_operation"."operation_id" is null));