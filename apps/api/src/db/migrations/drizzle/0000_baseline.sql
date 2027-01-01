CREATE TYPE "public"."blockchain_enum" AS ENUM('bitcoin', 'litecoin', 'dogecoin', 'tron', 'ethereum', 'polygon', 'bsc', 'arbitrum', 'base', 'avalanche', 'optimism', 'solana', 'ton', 'ripple', 'monero');--> statement-breakpoint
CREATE TYPE "public"."charge_invoice_status_enum" AS ENUM('pending', 'underpaid', 'paid', 'overpaid', 'expired');--> statement-breakpoint
CREATE TYPE "public"."charge_type_enum" AS ENUM('charge', 'invoice');--> statement-breakpoint
CREATE TYPE "public"."deposit_status_enum" AS ENUM('pending', 'confirmed', 'orphaned');--> statement-breakpoint
CREATE TYPE "public"."fiat_currency_enum" AS ENUM('RUB', 'USD', 'EUR');--> statement-breakpoint
CREATE TYPE "public"."ledger_account_kind_enum" AS ENUM('external', 'wallet_deposit', 'wallet_gas', 'clearing_payout', 'clearing_sweep', 'expense_network_fee');--> statement-breakpoint
CREATE TYPE "public"."ledger_tx_type_enum" AS ENUM('deposit_confirm', 'deposit_reorg', 'energy_fund', 'payout_reserve', 'payout_settle', 'payout_release', 'sweep_reserve', 'sweep_settle', 'sweep_release', 'fee_adjustment');--> statement-breakpoint
CREATE TYPE "public"."payout_status_enum" AS ENUM('planned', 'transaction-created', 'broadcasted', 'completed', 'failed');--> statement-breakpoint
CREATE TYPE "public"."role_enum" AS ENUM('1', '4');--> statement-breakpoint
CREATE TYPE "public"."token_enum" AS ENUM('ETH', 'BTC', 'TRX', 'XMR', 'SOL', 'GRAM', 'BNB', 'POL', 'USDT', 'USDC', 'LTC', 'DAI', 'XRP', 'ARB', 'AVAX', 'OP', 'USDS', 'LINK', 'DOGE');--> statement-breakpoint
CREATE TYPE "public"."transfer_execution_status_enum" AS ENUM('planned', 'transaction-created', 'broadcasted', 'completed', 'failed');--> statement-breakpoint
CREATE TYPE "public"."transfer_stage_enum" AS ENUM('created', 'in-process', 'finished');--> statement-breakpoint
CREATE TYPE "public"."webhook_status_enum" AS ENUM('pending', 'processing', 'retrying', 'delivered', 'abandoned');--> statement-breakpoint
CREATE TYPE "public"."webhook_type_enum" AS ENUM('charge', 'invoice', 'payout');--> statement-breakpoint
CREATE TABLE "ledger_accounts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"code" varchar(180) NOT NULL,
	"kind" "ledger_account_kind_enum" NOT NULL,
	"user_id" bigint,
	"wallet_id" bigint,
	"blockchain" "blockchain_enum" NOT NULL,
	"token" "token_enum" NOT NULL,
	"balance_minor" numeric(78, 0) DEFAULT '0' NOT NULL,
	"allow_negative" boolean DEFAULT false NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "CHK_ledger_accounts_non_negative" CHECK ("ledger_accounts"."allow_negative" = TRUE OR "ledger_accounts"."balance_minor" >= 0)
);
--> statement-breakpoint
CREATE TABLE "ledger_entries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tx_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"blockchain" "blockchain_enum" NOT NULL,
	"token" "token_enum" NOT NULL,
	"amount_minor" numeric(78, 0) NOT NULL,
	"balance_after_minor" numeric(78, 0) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "CHK_ledger_entries_non_zero" CHECK ("ledger_entries"."amount_minor" <> 0)
);
--> statement-breakpoint
CREATE TABLE "ledger_transactions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"idempotency_key" varchar(255) NOT NULL,
	"type" "ledger_tx_type_enum" NOT NULL,
	"reverses_tx_id" uuid,
	"reference_type" varchar(64),
	"reference_id" varchar(128),
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "charge_invoices" (
	"charge_id" uuid PRIMARY KEY NOT NULL,
	"token" "token_enum" NOT NULL,
	"blockchain" "blockchain_enum" NOT NULL,
	"fiat_currency" "fiat_currency_enum" NOT NULL,
	"fiat_price" numeric(36, 2) NOT NULL,
	"crypto_price" numeric(36, 18) NOT NULL,
	"vs_crypto_rate" numeric(28, 18) NOT NULL,
	"tolerance_percent" numeric(5, 2) NOT NULL,
	"status" charge_invoice_status_enum DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "charge_wallets" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"charge_id" uuid NOT NULL,
	"blockchain" "blockchain_enum" NOT NULL,
	"address" varchar(255),
	"derivation_index" integer NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"broken" boolean DEFAULT false NOT NULL,
	"meta" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "charges" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"type" charge_type_enum NOT NULL,
	"reference" varchar(255),
	"memo" bigint,
	"project_id" uuid,
	"user_id" bigint,
	"special" boolean DEFAULT false NOT NULL,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "deposits" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"blockchain" "blockchain_enum" NOT NULL,
	"txid" varchar(256) NOT NULL,
	"transfer_index" integer DEFAULT 0 NOT NULL,
	"wallet_id" bigint NOT NULL,
	"user_id" bigint,
	"token" "token_enum" NOT NULL,
	"contract" varchar(255),
	"from_address" varchar(255),
	"to_address" varchar(255) NOT NULL,
	"amount_minor" numeric(78, 0) NOT NULL,
	"block_number" integer,
	"status" "deposit_status_enum" DEFAULT 'pending' NOT NULL,
	"confirmed_at" timestamp with time zone,
	"missing_checks" integer DEFAULT 0 NOT NULL,
	"utxo_data" jsonb,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "api_idempotency_keys" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"project_id" uuid NOT NULL,
	"scope" varchar(64) NOT NULL,
	"idempotency_key" varchar(255) NOT NULL,
	"request_hash" varchar(64) NOT NULL,
	"response_status" integer NOT NULL,
	"response_body" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"name" varchar(64) NOT NULL,
	"secret" varchar(64) NOT NULL,
	"invoice" jsonb NOT NULL,
	"webhook" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"user_id" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "block_cursors" (
	"blockchain" "blockchain_enum" PRIMARY KEY NOT NULL,
	"last_indexed_height" bigint NOT NULL,
	"last_indexed_hash" varchar(256),
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "energy_funding_transfers" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"funding_id" bigint NOT NULL,
	"target_wallet_id" bigint NOT NULL,
	"amount_minor" numeric(78, 0) NOT NULL,
	"fee_cost_minor" numeric(78, 0) DEFAULT '0' NOT NULL,
	"status" "transfer_execution_status_enum" DEFAULT 'planned' NOT NULL,
	"tx" jsonb,
	"error_message" text,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "energy_fundings" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" bigint NOT NULL,
	"main_wallet_id" bigint NOT NULL,
	"blockchain" "blockchain_enum" NOT NULL,
	"token" "token_enum" NOT NULL,
	"stage" "transfer_stage_enum" DEFAULT 'created' NOT NULL,
	"target_amount_minor" numeric(78, 0) NOT NULL,
	"recipient" varchar(255) NOT NULL,
	"start_withdrawal_process" boolean DEFAULT false NOT NULL,
	"meta" jsonb NOT NULL,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payouts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" bigint NOT NULL,
	"wallet_id" bigint NOT NULL,
	"blockchain" "blockchain_enum" NOT NULL,
	"token" "token_enum" NOT NULL,
	"recipient" varchar(255) NOT NULL,
	"amount_minor" numeric(78, 0) NOT NULL,
	"estimated_fee_minor" numeric(78, 0) NOT NULL,
	"actual_fee_minor" numeric(78, 0),
	"status" "payout_status_enum" DEFAULT 'planned' NOT NULL,
	"tx" jsonb,
	"reference" varchar(255),
	"error_message" text,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "withdrawal_transfers" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"withdrawal_id" bigint NOT NULL,
	"wallet_id" bigint NOT NULL,
	"amount_minor" numeric(78, 0) NOT NULL,
	"estimated_fee_minor" numeric(78, 0) DEFAULT '0' NOT NULL,
	"actual_fee_minor" numeric(78, 0),
	"status" "transfer_execution_status_enum" DEFAULT 'planned' NOT NULL,
	"tx" jsonb,
	"error_message" text,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "withdrawals" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" bigint NOT NULL,
	"funding_id" bigint,
	"blockchain" "blockchain_enum" NOT NULL,
	"token" "token_enum" NOT NULL,
	"stage" "transfer_stage_enum" DEFAULT 'created' NOT NULL,
	"recipient" varchar(255) NOT NULL,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gateway_settings" (
	"id" varchar(32) PRIMARY KEY DEFAULT 'default' NOT NULL,
	"data" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "session" (
	"sid" varchar PRIMARY KEY NOT NULL,
	"sess" json NOT NULL,
	"expire" timestamp (6) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_settings" (
	"user_id" bigint PRIMARY KEY NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"email" varchar(255) NOT NULL,
	"password_hash" varchar(255) NOT NULL,
	"role" "role_enum" DEFAULT '4' NOT NULL,
	"banned" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "webhook_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"webhook_id" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"http_status" integer,
	"response_body" text,
	"error" text,
	"duration_ms" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "webhooks" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"project_id" uuid NOT NULL,
	"type" "webhook_type_enum" NOT NULL,
	"event" varchar(128) NOT NULL,
	"data" jsonb NOT NULL,
	"status" "webhook_status_enum" DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"last_error" text,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_wallet_id_charge_wallets_id_fk" FOREIGN KEY ("wallet_id") REFERENCES "public"."charge_wallets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_tx_id_ledger_transactions_id_fk" FOREIGN KEY ("tx_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_account_id_ledger_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_transactions" ADD CONSTRAINT "ledger_transactions_reverses_tx_id_ledger_transactions_id_fk" FOREIGN KEY ("reverses_tx_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charge_invoices" ADD CONSTRAINT "charge_invoices_charge_id_charges_id_fk" FOREIGN KEY ("charge_id") REFERENCES "public"."charges"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charge_wallets" ADD CONSTRAINT "charge_wallets_charge_id_charges_id_fk" FOREIGN KEY ("charge_id") REFERENCES "public"."charges"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charges" ADD CONSTRAINT "charges_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charges" ADD CONSTRAINT "charges_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deposits" ADD CONSTRAINT "deposits_wallet_id_charge_wallets_id_fk" FOREIGN KEY ("wallet_id") REFERENCES "public"."charge_wallets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deposits" ADD CONSTRAINT "deposits_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_idempotency_keys" ADD CONSTRAINT "api_idempotency_keys_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "energy_funding_transfers" ADD CONSTRAINT "energy_funding_transfers_funding_id_energy_fundings_id_fk" FOREIGN KEY ("funding_id") REFERENCES "public"."energy_fundings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "energy_funding_transfers" ADD CONSTRAINT "energy_funding_transfers_target_wallet_id_charge_wallets_id_fk" FOREIGN KEY ("target_wallet_id") REFERENCES "public"."charge_wallets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "energy_fundings" ADD CONSTRAINT "energy_fundings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "energy_fundings" ADD CONSTRAINT "energy_fundings_main_wallet_id_charge_wallets_id_fk" FOREIGN KEY ("main_wallet_id") REFERENCES "public"."charge_wallets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_wallet_id_charge_wallets_id_fk" FOREIGN KEY ("wallet_id") REFERENCES "public"."charge_wallets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "withdrawal_transfers" ADD CONSTRAINT "withdrawal_transfers_withdrawal_id_withdrawals_id_fk" FOREIGN KEY ("withdrawal_id") REFERENCES "public"."withdrawals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "withdrawal_transfers" ADD CONSTRAINT "withdrawal_transfers_wallet_id_charge_wallets_id_fk" FOREIGN KEY ("wallet_id") REFERENCES "public"."charge_wallets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "withdrawals" ADD CONSTRAINT "withdrawals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "withdrawals" ADD CONSTRAINT "withdrawals_funding_id_energy_fundings_id_fk" FOREIGN KEY ("funding_id") REFERENCES "public"."energy_fundings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_webhook_id_webhooks_id_fk" FOREIGN KEY ("webhook_id") REFERENCES "public"."webhooks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhooks" ADD CONSTRAINT "webhooks_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "UQ_ledger_accounts_code" ON "ledger_accounts" USING btree ("code");--> statement-breakpoint
CREATE INDEX "IDX_ledger_accounts_wallet" ON "ledger_accounts" USING btree ("wallet_id","blockchain","token");--> statement-breakpoint
CREATE INDEX "IDX_ledger_accounts_user_asset" ON "ledger_accounts" USING btree ("user_id","blockchain","token");--> statement-breakpoint
CREATE INDEX "IDX_ledger_accounts_kind_asset" ON "ledger_accounts" USING btree ("kind","blockchain","token");--> statement-breakpoint
CREATE INDEX "IDX_ledger_entries_tx_id" ON "ledger_entries" USING btree ("tx_id");--> statement-breakpoint
CREATE INDEX "IDX_ledger_entries_account_created" ON "ledger_entries" USING btree ("account_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "UQ_ledger_transactions_idempotency_key" ON "ledger_transactions" USING btree ("idempotency_key");--> statement-breakpoint
CREATE INDEX "IDX_ledger_transactions_reference" ON "ledger_transactions" USING btree ("reference_type","reference_id");--> statement-breakpoint
CREATE INDEX "IDX_ledger_transactions_reverses_tx_id" ON "ledger_transactions" USING btree ("reverses_tx_id") WHERE "ledger_transactions"."reverses_tx_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "IDX_ledger_transactions_created_at" ON "ledger_transactions" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "IDX_charge_invoices_expiring" ON "charge_invoices" USING btree ("expires_at") WHERE "charge_invoices"."status" IN ('pending', 'underpaid');--> statement-breakpoint
CREATE INDEX "IDX_charge_wallets_charge_id" ON "charge_wallets" USING btree ("charge_id");--> statement-breakpoint
CREATE INDEX "IDX_charge_wallets_active_address" ON "charge_wallets" USING btree ("address","blockchain") WHERE "charge_wallets"."active" = TRUE AND "charge_wallets"."address" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "UQ_charge_wallets_charge_blockchain" ON "charge_wallets" USING btree ("charge_id","blockchain");--> statement-breakpoint
CREATE UNIQUE INDEX "UQ_charges_memo" ON "charges" USING btree ("memo") WHERE "charges"."memo" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "IDX_charges_project_id" ON "charges" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "IDX_charges_user_id" ON "charges" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "UQ_deposits_identity" ON "deposits" USING btree ("blockchain","txid","wallet_id","token","transfer_index");--> statement-breakpoint
CREATE INDEX "IDX_deposits_wallet_id" ON "deposits" USING btree ("wallet_id");--> statement-breakpoint
CREATE INDEX "IDX_deposits_user_id" ON "deposits" USING btree ("user_id") WHERE "deposits"."user_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "IDX_deposits_pending_chain_block" ON "deposits" USING btree ("blockchain","block_number") WHERE "deposits"."status" = 'pending' AND "deposits"."block_number" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "IDX_deposits_created_at" ON "deposits" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "UQ_api_idempotency_project_scope_key" ON "api_idempotency_keys" USING btree ("project_id","scope","idempotency_key");--> statement-breakpoint
CREATE INDEX "IDX_projects_user_id" ON "projects" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "IDX_energy_funding_transfers_funding_id" ON "energy_funding_transfers" USING btree ("funding_id");--> statement-breakpoint
CREATE INDEX "IDX_energy_fundings_user_id" ON "energy_fundings" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "IDX_payouts_project_id" ON "payouts" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "IDX_payouts_user_id" ON "payouts" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "IDX_payouts_status" ON "payouts" USING btree ("status");--> statement-breakpoint
CREATE INDEX "IDX_withdrawal_transfers_withdrawal_id" ON "withdrawal_transfers" USING btree ("withdrawal_id");--> statement-breakpoint
CREATE INDEX "IDX_withdrawals_user_id" ON "withdrawals" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "IDX_session_expire" ON "session" USING btree ("expire");--> statement-breakpoint
CREATE INDEX "IDX_users_role" ON "users" USING btree ("role");--> statement-breakpoint
CREATE INDEX "IDX_webhook_deliveries_webhook_id" ON "webhook_deliveries" USING btree ("webhook_id");--> statement-breakpoint
CREATE INDEX "IDX_webhooks_project_id" ON "webhooks" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "IDX_webhooks_pending" ON "webhooks" USING btree ("status","next_attempt_at") WHERE "webhooks"."status" IN ('pending', 'retrying', 'processing');--> statement-breakpoint
CREATE INDEX "IDX_webhooks_cleanup" ON "webhooks" USING btree ("created_at") WHERE "webhooks"."status" IN ('delivered', 'abandoned');