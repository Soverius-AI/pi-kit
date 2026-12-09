CREATE TABLE "remote_account_deletion" (
	"subject" text PRIMARY KEY NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "remote_account_deletion_subject_check" CHECK (length("remote_account_deletion"."subject") between 1 and 255)
);
