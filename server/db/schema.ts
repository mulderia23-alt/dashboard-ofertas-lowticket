// Dashboard de Ofertas Lowticket — esquema do banco (Postgres / Neon, Drizzle).
import { pgTable, serial, integer, text, boolean, timestamp, real, uniqueIndex, index, customType } from 'drizzle-orm/pg-core';

// bytea não tem export próprio no drizzle-orm 0.45: usa customType.
// Em produção (Neon) o Buffer vai direto. Em teste local (pg-mem, USE_PG_MEM=1)
// o pg-mem não serializa Buffer binário como parâmetro — ele tenta JSON e
// quebra com bytes arbitrários — então enviamos o literal hex `\x...`, que o
// pg-mem aceita como bytea, e convertemos de volta na leitura.
const bytea = customType<{ data: Buffer; driverData: Buffer | string }>({
  dataType() {
    return 'bytea';
  },
  toDriver(value: Buffer) {
    if (process.env.USE_PG_MEM === '1') return `\\x${value.toString('hex')}` as unknown as Buffer;
    return value;
  },
  fromDriver(value: unknown) {
    if (typeof value === 'string') {
      const hex = value.startsWith('\\x') ? value.slice(2) : value;
      return Buffer.from(hex, 'hex');
    }
    if (Buffer.isBuffer(value) && value.length > 2 && value[0] === 0x5c && value[1] === 0x78) {
      // pg-mem devolve o literal `\x<hex>` como Buffer de texto.
      return Buffer.from(value.subarray(2).toString('utf8'), 'hex');
    }
    return value as Buffer;
  }
});

export const offers = pgTable(
  'offers',
  {
    id: serial('id').primaryKey(),
    title: text('title').notNull(),
    advertiser: text('advertiser').notNull().default(''),
    country: text('country').notNull().default('BR'), // BR | MX | US | IT | PT
    format: text('format').notNull().default('PDF'), // PDF | Mapa visual | Atlas | Info-app | Aplicativo
    funnel: text('funnel').notNull().default('Pagina'), // Pagina | VSL | TSL | Quiz
    priceText: text('price_text').notNull().default(''),
    priceValue: real('price_value'),
    creativesCount: integer('creatives_count').notNull().default(0),
    daysActive: integer('days_active').notNull().default(0),
    adStartDate: text('ad_start_date').notNull().default(''),
    keyword: text('keyword').notNull().default(''),
    language: text('language').notNull().default(''),
    libraryUrl: text('library_url').notNull(),
    salesUrl: text('sales_url').notNull(),
    notes: text('notes').notNull().default(''),
    status: text('status').notNull().default('nova'), // nova | analisando | modelar | modelada | descartada
    isFavorite: boolean('is_favorite').notNull().default(false),
    imageBlobKey: text('image_blob_key').notNull().default(''),
    imageData: bytea('image_data'),
    imageMime: text('image_mime'),
    // Colunas dedicadas (o artefato lia regex sobre notes; aqui as abas leem
    // destas colunas, mas toda escrita mantém também a linha no notes).
    movementDelta: integer('movement_delta'),
    movementDate: text('movement_date'),
    priorityRank: integer('priority_rank'),
    priorityReason: text('priority_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
  },
  (t) => [
    uniqueIndex('offers_library_url_unique').on(t.libraryUrl),
    uniqueIndex('offers_sales_url_unique').on(t.salesUrl),
    index('offers_status_idx').on(t.status),
    index('offers_country_idx').on(t.country),
    index('offers_priority_rank_idx').on(t.priorityRank),
    index('offers_created_at_idx').on(t.createdAt)
  ]
);
