ALTER TYPE "public"."ledger_account_kind_enum" ADD VALUE 'clearing_energy' BEFORE 'clearing_sweep';--> statement-breakpoint
ALTER TYPE "public"."ledger_tx_type_enum" ADD VALUE 'energy_reserve' BEFORE 'energy_fund';--> statement-breakpoint
ALTER TYPE "public"."ledger_tx_type_enum" ADD VALUE 'energy_settle' BEFORE 'energy_fund';--> statement-breakpoint
ALTER TYPE "public"."ledger_tx_type_enum" ADD VALUE 'energy_release' BEFORE 'energy_fund';--> statement-breakpoint
ALTER TABLE "energy_funding_transfers" ADD COLUMN "estimated_fee_minor" numeric(78, 0) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "withdrawal_transfers" ADD COLUMN "consolidation_wallets" jsonb;