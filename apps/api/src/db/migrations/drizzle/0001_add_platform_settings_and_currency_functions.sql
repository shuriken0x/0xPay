CREATE TABLE "platform_settings" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"prices_data" jsonb NOT NULL,
	"networks_data" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE OR REPLACE FUNCTION get_native_token(
	blockchain blockchain_enum,
	data jsonb
)
	RETURNS token_enum
	LANGUAGE sql
	STABLE
AS
$$
SELECT token::token_enum
FROM jsonb_each(data -> blockchain::varchar) AS t(token, value)
WHERE value ->> 'contract' IS NULL
LIMIT 1;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION get_format_and_convert_configuration()
	RETURNS jsonb
	LANGUAGE plpgsql
	STABLE
AS
$$
DECLARE
	v_prices_data   jsonb;
	v_networks_data jsonb;
BEGIN
	SELECT prices_data, networks_data
	INTO v_prices_data, v_networks_data
	FROM platform_settings
	WHERE id = 1::smallint;

	IF v_prices_data IS NULL OR v_networks_data IS NULL THEN
		RETURN NULL;
	END IF;

	RETURN jsonb_build_object('pricesData', v_prices_data, 'networksData', v_networks_data);
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION format_and_convert(
	amount numeric,
	token token_enum,
	blockchain blockchain_enum,
	to_currency fiat_currency_enum,
	configuration jsonb
)
	RETURNS numeric
	LANGUAGE plpgsql
	STABLE
AS
$$
DECLARE
	v_price          numeric;
	v_decimal_places integer;
BEGIN
	IF configuration IS NULL THEN
		RETURN 0;
	END IF;

	v_price := jsonb_extract_path_text(
		jsonb_extract_path(configuration, 'pricesData'),
		token::varchar,
		to_currency::varchar
	)::numeric;

	v_decimal_places := jsonb_extract_path_text(
		jsonb_extract_path(configuration, 'networksData'),
		blockchain::varchar,
		token::varchar,
		'decimals'
	)::integer;

	IF v_decimal_places IS NULL THEN
		RAISE EXCEPTION 'Unable to get decimal places for % on %', token, blockchain;
	END IF;

	IF v_price IS NULL THEN
		RAISE EXCEPTION 'Unable to get price for % in %', token, to_currency;
	END IF;

	RETURN (amount / pow(10::numeric, v_decimal_places)) * v_price;
END;
$$;
