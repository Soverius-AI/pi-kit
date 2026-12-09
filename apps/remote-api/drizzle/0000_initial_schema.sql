CREATE TABLE "remote_browser_session" (
	"token_digest" text PRIMARY KEY NOT NULL,
	"subject" text NOT NULL,
	"claims" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "remote_browser_session_token_digest_check" CHECK ("remote_browser_session"."token_digest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "remote_browser_session_subject_check" CHECK (length("remote_browser_session"."subject") between 1 and 255)
);
--> statement-breakpoint
CREATE TABLE "remote_cloud_account" (
	"subject" text PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"display_name" text,
	CONSTRAINT "remote_cloud_account_email_key" UNIQUE("email"),
	CONSTRAINT "remote_cloud_account_email_check" CHECK ("remote_cloud_account"."email" = lower("remote_cloud_account"."email"))
);
--> statement-breakpoint
CREATE TABLE "remote_installation" (
	"name" text PRIMARY KEY NOT NULL,
	"value" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "remote_notification_delivery" (
	"device_id" text NOT NULL,
	"host_id" uuid NOT NULL,
	"thread_id" text NOT NULL,
	"attention_id" text NOT NULL,
	"attempts" integer NOT NULL,
	"finished" boolean NOT NULL,
	"retry_at" timestamp with time zone NOT NULL,
	CONSTRAINT "remote_notification_delivery_pkey" PRIMARY KEY("device_id","host_id","thread_id")
);
--> statement-breakpoint
CREATE TABLE "remote_notification_device" (
	"id" text PRIMARY KEY NOT NULL,
	"subject" text NOT NULL,
	"email" text NOT NULL,
	"session_digest" text NOT NULL,
	"platform" text NOT NULL,
	"sealed_token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "remote_notification_device_session_digest_key" UNIQUE("session_digest"),
	CONSTRAINT "remote_notification_device_platform_check" CHECK ("remote_notification_device"."platform" in ('ios', 'android'))
);
--> statement-breakpoint
CREATE TABLE "remote_runner_attempt" (
	"job_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"runner_id" uuid NOT NULL,
	"state" text DEFAULT 'running' NOT NULL,
	"lease_until" timestamp with time zone NOT NULL,
	"deadline" timestamp with time zone NOT NULL,
	"claimed_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "remote_runner_attempt_pkey" PRIMARY KEY("job_id","number"),
	CONSTRAINT "remote_runner_attempt_state_check" CHECK ("remote_runner_attempt"."state" in ('running', 'lost', 'succeeded', 'failed', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "remote_runner_enrollment" (
	"digest" text PRIMARY KEY NOT NULL,
	"group_id" uuid NOT NULL,
	"name" text NOT NULL,
	"platform" text NOT NULL,
	"arch" text NOT NULL,
	"labels" text[] NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"runner_id" uuid
);
--> statement-breakpoint
CREATE TABLE "remote_runner_group" (
	"id" uuid PRIMARY KEY NOT NULL,
	"team_id" uuid NOT NULL,
	"name" text NOT NULL,
	"mode" text NOT NULL,
	"repositories" text[] NOT NULL,
	"concurrency" integer NOT NULL,
	"bootstrap_digest" text,
	"metrics_digest" text,
	CONSTRAINT "remote_runner_group_team_id_name_key" UNIQUE("team_id","name"),
	CONSTRAINT "remote_runner_group_mode_check" CHECK ("remote_runner_group"."mode" in ('machine', 'kubernetes')),
	CONSTRAINT "remote_runner_group_concurrency_check" CHECK ("remote_runner_group"."concurrency" between 1 and 20)
);
--> statement-breakpoint
CREATE TABLE "remote_runner_job" (
	"id" uuid PRIMARY KEY NOT NULL,
	"group_id" uuid NOT NULL,
	"requester" text NOT NULL,
	"request_id" uuid NOT NULL,
	"spec" jsonb NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"result" jsonb,
	"publish_claim" uuid,
	"publish_claimed_at" timestamp with time zone,
	"pull_request" text,
	"approved_at" timestamp with time zone,
	"approved_by" text,
	CONSTRAINT "remote_runner_job_group_id_request_id_key" UNIQUE("group_id","request_id"),
	CONSTRAINT "remote_runner_job_state_check" CHECK ("remote_runner_job"."state" in ('queued', 'running', 'succeeded', 'failed', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "remote_runner" (
	"id" uuid PRIMARY KEY NOT NULL,
	"group_id" uuid NOT NULL,
	"installation" uuid NOT NULL,
	"name" text NOT NULL,
	"platform" text NOT NULL,
	"arch" text NOT NULL,
	"labels" text[] DEFAULT '{}' NOT NULL,
	"version" text NOT NULL,
	"digest" text NOT NULL,
	"expires_at" timestamp with time zone,
	"last_seen" timestamp with time zone,
	"draining" boolean DEFAULT false NOT NULL,
	"revoked" boolean DEFAULT false NOT NULL,
	CONSTRAINT "remote_runner_digest_key" UNIQUE("digest"),
	CONSTRAINT "remote_runner_group_id_installation_key" UNIQUE("group_id","installation")
);
--> statement-breakpoint
CREATE TABLE "remote_session_archive" (
	"team_id" uuid NOT NULL,
	"host_id" uuid NOT NULL,
	"host_name" text NOT NULL,
	"thread_id" text NOT NULL,
	"title" text NOT NULL,
	"updated_ms" bigint NOT NULL,
	"sealed" text NOT NULL,
	CONSTRAINT "remote_session_archive_pkey" PRIMARY KEY("team_id","host_id","thread_id")
);
--> statement-breakpoint
CREATE TABLE "remote_team_invitation" (
	"id" uuid PRIMARY KEY NOT NULL,
	"team_id" uuid NOT NULL,
	"email" text NOT NULL,
	"role" text NOT NULL,
	"token_digest" text NOT NULL,
	"inviter" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"state" text NOT NULL,
	"delivery" text NOT NULL,
	"accepted_subject" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "remote_team_invitation_token_digest_key" UNIQUE("token_digest"),
	CONSTRAINT "remote_team_invitation_team_id_email_key" UNIQUE("team_id","email"),
	CONSTRAINT "remote_team_invitation_role_check" CHECK ("remote_team_invitation"."role" in ('viewer', 'operator')),
	CONSTRAINT "remote_team_invitation_state_check" CHECK ("remote_team_invitation"."state" in ('pending', 'accepted', 'revoked')),
	CONSTRAINT "remote_team_invitation_delivery_check" CHECK ("remote_team_invitation"."delivery" in ('sending', 'sent', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "remote_team_audit" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "remote_team_audit_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"team_id" uuid NOT NULL,
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"target" text NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "remote_team_deletion" (
	"team_id" uuid PRIMARY KEY NOT NULL,
	"actor" text NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "remote_team_host" (
	"id" uuid PRIMARY KEY NOT NULL,
	"team_id" uuid NOT NULL,
	"name" text NOT NULL,
	"key_digest" text NOT NULL,
	"applied_policy_revision" integer,
	"policy_confirmed_at" timestamp with time zone,
	CONSTRAINT "remote_team_host_key_digest_key" UNIQUE("key_digest")
);
--> statement-breakpoint
CREATE TABLE "remote_team_key" (
	"team_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"encrypted" text NOT NULL,
	CONSTRAINT "remote_team_key_pkey" PRIMARY KEY("team_id","provider")
);
--> statement-breakpoint
CREATE TABLE "remote_team_member" (
	"team_id" uuid NOT NULL,
	"subject" text NOT NULL,
	"role" text NOT NULL,
	CONSTRAINT "remote_team_member_pkey" PRIMARY KEY("team_id","subject"),
	CONSTRAINT "remote_team_member_role_check" CHECK ("remote_team_member"."role" in ('owner', 'operator', 'viewer'))
);
--> statement-breakpoint
CREATE TABLE "remote_team" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"required_skills" text[] DEFAULT '{}' NOT NULL,
	"host_policy" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"host_policy_revision" integer DEFAULT 1 NOT NULL,
	"required_skill_installs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"archive_sessions" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "remote_usage_line" (
	"operation" uuid NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"requests" bigint NOT NULL,
	"input" bigint NOT NULL,
	"output" bigint NOT NULL,
	"cache_read" bigint NOT NULL,
	"cache_write" bigint NOT NULL,
	"cost_state" text NOT NULL,
	"cost_usd" numeric,
	CONSTRAINT "remote_usage_line_pkey" PRIMARY KEY("operation","provider","model"),
	CONSTRAINT "remote_usage_line_requests_check" CHECK ("remote_usage_line"."requests" >= 0),
	CONSTRAINT "remote_usage_line_input_check" CHECK ("remote_usage_line"."input" >= 0),
	CONSTRAINT "remote_usage_line_output_check" CHECK ("remote_usage_line"."output" >= 0),
	CONSTRAINT "remote_usage_line_cache_read_check" CHECK ("remote_usage_line"."cache_read" >= 0),
	CONSTRAINT "remote_usage_line_cache_write_check" CHECK ("remote_usage_line"."cache_write" >= 0),
	CONSTRAINT "remote_usage_line_cost_state_check" CHECK ("remote_usage_line"."cost_state" in ('estimated', 'zero', 'unknown')),
	CONSTRAINT "remote_usage_line_cost_usd_check" CHECK ("remote_usage_line"."cost_usd" is null or "remote_usage_line"."cost_usd" > 0),
	CONSTRAINT "remote_usage_line_check" CHECK (("remote_usage_line"."cost_state" = 'estimated') = ("remote_usage_line"."cost_usd" is not null))
);
--> statement-breakpoint
CREATE TABLE "remote_usage_operation" (
	"id" uuid PRIMARY KEY NOT NULL,
	"team_id" uuid NOT NULL,
	"source" text NOT NULL,
	"actor" text NOT NULL,
	"executor" text NOT NULL,
	"project" text NOT NULL,
	"dispatched_at" timestamp with time zone NOT NULL,
	"host_id" uuid,
	"thread_id" text,
	"operation_id" uuid,
	"job_id" uuid,
	"attempt" integer,
	CONSTRAINT "remote_usage_operation_host_id_thread_id_operation_id_key" UNIQUE("host_id","thread_id","operation_id"),
	CONSTRAINT "remote_usage_operation_job_id_attempt_key" UNIQUE("job_id","attempt"),
	CONSTRAINT "remote_usage_operation_source_check" CHECK ("remote_usage_operation"."source" in ('interactive', 'runner')),
	CONSTRAINT "remote_usage_operation_check" CHECK (("remote_usage_operation"."source" = 'interactive' and "remote_usage_operation"."host_id" is not null and "remote_usage_operation"."thread_id" is not null
        and "remote_usage_operation"."operation_id" is not null and "remote_usage_operation"."job_id" is null and "remote_usage_operation"."attempt" is null)
      or ("remote_usage_operation"."source" = 'runner' and "remote_usage_operation"."job_id" is not null and "remote_usage_operation"."attempt" is not null
        and "remote_usage_operation"."host_id" is null and "remote_usage_operation"."thread_id" is null and "remote_usage_operation"."operation_id" is null))
);
--> statement-breakpoint
CREATE TABLE "remote_usage_report" (
	"operation" uuid PRIMARY KEY NOT NULL,
	"status" text NOT NULL,
	"reported_at" timestamp with time zone NOT NULL,
	CONSTRAINT "remote_usage_report_status_check" CHECK ("remote_usage_report"."status" in ('measured', 'unavailable'))
);
--> statement-breakpoint
CREATE TABLE "remote_workspace_git_credential" (
	"team_id" uuid NOT NULL,
	"repository" text NOT NULL,
	"origin" text NOT NULL,
	"encrypted" text NOT NULL,
	CONSTRAINT "remote_workspace_git_credential_pkey" PRIMARY KEY("team_id","repository")
);
--> statement-breakpoint
ALTER TABLE "remote_notification_delivery" ADD CONSTRAINT "remote_notification_delivery_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "public"."remote_notification_device"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remote_notification_delivery" ADD CONSTRAINT "remote_notification_delivery_host_id_fkey" FOREIGN KEY ("host_id") REFERENCES "public"."remote_team_host"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remote_notification_device" ADD CONSTRAINT "remote_notification_device_subject_fkey" FOREIGN KEY ("subject") REFERENCES "public"."remote_cloud_account"("subject") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remote_runner_attempt" ADD CONSTRAINT "remote_runner_attempt_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "public"."remote_runner_job"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remote_runner_attempt" ADD CONSTRAINT "remote_runner_attempt_runner_id_fkey" FOREIGN KEY ("runner_id") REFERENCES "public"."remote_runner"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remote_runner_enrollment" ADD CONSTRAINT "remote_runner_enrollment_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "public"."remote_runner_group"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remote_runner_enrollment" ADD CONSTRAINT "remote_runner_enrollment_runner_id_fkey" FOREIGN KEY ("runner_id") REFERENCES "public"."remote_runner"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remote_runner_group" ADD CONSTRAINT "remote_runner_group_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "public"."remote_team"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remote_runner_job" ADD CONSTRAINT "remote_runner_job_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "public"."remote_runner_group"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remote_runner" ADD CONSTRAINT "remote_runner_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "public"."remote_runner_group"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remote_session_archive" ADD CONSTRAINT "remote_session_archive_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "public"."remote_team"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remote_team_invitation" ADD CONSTRAINT "remote_team_invitation_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "public"."remote_team"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remote_team_audit" ADD CONSTRAINT "remote_team_audit_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "public"."remote_team"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remote_team_host" ADD CONSTRAINT "remote_team_host_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "public"."remote_team"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remote_team_key" ADD CONSTRAINT "remote_team_key_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "public"."remote_team"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remote_team_member" ADD CONSTRAINT "remote_team_member_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "public"."remote_team"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remote_usage_line" ADD CONSTRAINT "remote_usage_line_operation_fkey" FOREIGN KEY ("operation") REFERENCES "public"."remote_usage_report"("operation") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remote_usage_operation" ADD CONSTRAINT "remote_usage_operation_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "public"."remote_team"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remote_usage_report" ADD CONSTRAINT "remote_usage_report_operation_fkey" FOREIGN KEY ("operation") REFERENCES "public"."remote_usage_operation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remote_workspace_git_credential" ADD CONSTRAINT "remote_workspace_git_credential_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "public"."remote_team"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "remote_browser_session_expiry" ON "remote_browser_session" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "remote_notification_device_subject" ON "remote_notification_device" USING btree ("subject");--> statement-breakpoint
CREATE INDEX "remote_notification_device_expiry" ON "remote_notification_device" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "remote_runner_attempt_active" ON "remote_runner_attempt" USING btree ("runner_id","lease_until") WHERE "remote_runner_attempt"."state" = 'running';--> statement-breakpoint
CREATE INDEX "remote_runner_job_queue" ON "remote_runner_job" USING btree ("group_id","state","created_at","id");--> statement-breakpoint
CREATE INDEX "remote_session_archive_latest" ON "remote_session_archive" USING btree ("team_id","updated_ms" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "remote_team_audit_team_id" ON "remote_team_audit" USING btree ("team_id","id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "remote_team_audit_handover" ON "remote_team_audit" USING btree ("team_id","id" DESC NULLS FIRST) WHERE "remote_team_audit"."action" in ('owner.transferred', 'owner.recovered');--> statement-breakpoint
CREATE INDEX "remote_team_host_team" ON "remote_team_host" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX "remote_team_member_subject" ON "remote_team_member" USING btree ("subject");--> statement-breakpoint
CREATE UNIQUE INDEX "remote_team_single_owner" ON "remote_team_member" USING btree ("team_id") WHERE "remote_team_member"."role" = 'owner';--> statement-breakpoint
CREATE INDEX "remote_usage_operation_team" ON "remote_usage_operation" USING btree ("team_id","dispatched_at");--> statement-breakpoint
CREATE INDEX "remote_usage_operation_actor" ON "remote_usage_operation" USING btree ("team_id","actor","dispatched_at");