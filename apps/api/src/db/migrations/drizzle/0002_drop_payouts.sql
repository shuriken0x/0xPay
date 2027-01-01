DELETE FROM "webhooks" WHERE "type" = 'payout';--> statement-breakpoint
DELETE FROM "ledger_entries" WHERE "tx_id" IN (SELECT "id" FROM "ledger_transactions" WHERE "type" IN ('payout_reserve', 'payout_settle', 'payout_release')) OR "account_id" IN (SELECT "id" FROM "ledger_accounts" WHERE "kind" = 'clearing_payout');--> statement-breakpoint
DELETE FROM "ledger_transactions" WHERE "type" IN ('payout_reserve', 'payout_settle', 'payout_release');--> statement-breakpoint
DELETE FROM "ledger_accounts" WHERE "kind" = 'clearing_payout';--> statement-breakpoint
DROP TABLE "payouts" CASCADE;--> statement-breakpoint
ALTER TABLE "ledger_accounts" ALTER COLUMN "kind" SET DATA TYPE text;--> statement-breakpoint
DROP TYPE "public"."ledger_account_kind_enum";--> statement-breakpoint
CREATE TYPE "public"."ledger_account_kind_enum" AS ENUM('external', 'wallet_deposit', 'wallet_gas', 'clearing_sweep', 'expense_network_fee');--> statement-breakpoint
ALTER TABLE "ledger_accounts" ALTER COLUMN "kind" SET DATA TYPE "public"."ledger_account_kind_enum" USING "kind"::"public"."ledger_account_kind_enum";--> statement-breakpoint
ALTER TABLE "ledger_transactions" ALTER COLUMN "type" SET DATA TYPE text;--> statement-breakpoint
DROP TYPE "public"."ledger_tx_type_enum";--> statement-breakpoint
CREATE TYPE "public"."ledger_tx_type_enum" AS ENUM('deposit_confirm', 'deposit_reorg', 'energy_fund', 'sweep_reserve', 'sweep_settle', 'sweep_release', 'fee_adjustment');--> statement-breakpoint
ALTER TABLE "ledger_transactions" ALTER COLUMN "type" SET DATA TYPE "public"."ledger_tx_type_enum" USING "type"::"public"."ledger_tx_type_enum";--> statement-breakpoint
ALTER TABLE "webhooks" ALTER COLUMN "type" SET DATA TYPE text;--> statement-breakpoint
DROP TYPE "public"."webhook_type_enum";--> statement-breakpoint
CREATE TYPE "public"."webhook_type_enum" AS ENUM('charge', 'invoice');--> statement-breakpoint
ALTER TABLE "webhooks" ALTER COLUMN "type" SET DATA TYPE "public"."webhook_type_enum" USING "type"::"public"."webhook_type_enum";--> statement-breakpoint
DROP TYPE "public"."payout_status_enum";