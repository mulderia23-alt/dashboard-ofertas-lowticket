CREATE TABLE "offers" (
	"id" serial PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"advertiser" text DEFAULT '' NOT NULL,
	"country" text DEFAULT 'BR' NOT NULL,
	"format" text DEFAULT 'PDF' NOT NULL,
	"funnel" text DEFAULT 'Pagina' NOT NULL,
	"price_text" text DEFAULT '' NOT NULL,
	"price_value" real,
	"creatives_count" integer DEFAULT 0 NOT NULL,
	"days_active" integer DEFAULT 0 NOT NULL,
	"ad_start_date" text DEFAULT '' NOT NULL,
	"keyword" text DEFAULT '' NOT NULL,
	"language" text DEFAULT '' NOT NULL,
	"library_url" text NOT NULL,
	"sales_url" text NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'nova' NOT NULL,
	"is_favorite" boolean DEFAULT false NOT NULL,
	"image_blob_key" text DEFAULT '' NOT NULL,
	"image_data" "bytea",
	"image_mime" text,
	"movement_delta" integer,
	"movement_date" text,
	"priority_rank" integer,
	"priority_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "offers_library_url_unique" ON "offers" USING btree ("library_url");--> statement-breakpoint
CREATE UNIQUE INDEX "offers_sales_url_unique" ON "offers" USING btree ("sales_url");--> statement-breakpoint
CREATE INDEX "offers_status_idx" ON "offers" USING btree ("status");--> statement-breakpoint
CREATE INDEX "offers_country_idx" ON "offers" USING btree ("country");--> statement-breakpoint
CREATE INDEX "offers_priority_rank_idx" ON "offers" USING btree ("priority_rank");--> statement-breakpoint
CREATE INDEX "offers_created_at_idx" ON "offers" USING btree ("created_at");