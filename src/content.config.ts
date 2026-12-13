import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

const FORBIDDEN_STREET_RE = /(^|\b)(via|viale|corso|piazza|largo|vicolo|piazzale|foro|bastioni)\s+[a-zà-ú]/i;

const safeZoneString = z
  .string()
  .min(2)
  .refine(
    (val) => !FORBIDDEN_STREET_RE.test(val),
    'Regola di riservatezza Jumis: indicare solo la zona/quartiere, mai vie, piazze o indirizzi.'
  );

const barChartRowSchema = z.object({
  label: z.string(),
  valueLabel: z.string(),
  widthPercent: z.number().min(0).max(100),
  tone: z.enum(['grafite', 'verde', 'rovere']).optional(),
  emphasize: z.boolean().optional(),
});

const kpiItemSchema = z.object({
  value: z.string(),
  label: z.string(),
  tone: z.enum(['grafite', 'verde', 'terracotta', 'rovere']).optional(),
});

const progetti = defineCollection({
  loader: glob({ pattern: '*.json', base: './src/content/progetti' }),
  schema: ({ image }) =>
    z
      .object({
        episode: z.string().regex(/^\d{2}$/),
        slug: z.string().min(2),
        status: z.enum(['published', 'coming_soon']),
        title: z.string(),
        zoneShort: safeZoneString,
        summaryLine: safeZoneString,
        homeCardImage: image(),
        homeCardAlt: z.string().min(8),
        indexCardImage: image(),
        indexCardAlt: z.string().min(8),
        detail: z
          .object({
            seoTitle: z.string(),
            seoDescription: z.string(),
            headingHtml: z.string(),
            lead: z.string(),
            meta: z.array(
              z.object({
                label: z.string(),
                value: z.string(),
              })
            ),
            heroImage: image(),
            heroImageAlt: z.string().min(8),
            challenge: z.object({
              eyebrow: z.string(),
              headingHtml: z.string(),
              body: z.string(),
            }),
            beforeAfter: z.object({
              eyebrow: z.string(),
              headingHtml: z.string(),
              pairs: z
                .array(
                  z.object({
                    label: z.string(),
                    preImage: image(),
                    postImage: image(),
                    altPre: z.string().min(8),
                    altPost: z.string().min(8),
                    desc: z.string(),
                    ratio: z.string(),
                    maxWidth: z.string().optional(),
                  })
                )
                .min(1),
            }),
            drawings: z.object({
              eyebrow: z.string(),
              headingHtml: z.string(),
              bullets: z.array(z.string()).min(1),
              planBefore: image(),
              planDemolitionConstruction: image(),
              planAfter: image(),
            }),
            interiorBlocks: z
              .object({
                eyebrow: z.string(),
                headingHtml: z.string(),
                lead: z.string(),
                slides: z.array(
                  z.object({
                    code: z.string(),
                    title: z.string(),
                    description: z.string(),
                    mainImage: image(),
                    mainAlt: z.string(),
                    moodboardImage: image(),
                    moodboardAlt: z.string(),
                    detailImage: image(),
                    detailAlt: z.string(),
                  })
                ),
              })
              .optional(),
            constructionSite: z.object({
              eyebrow: z.string(),
              headingHtml: z.string(),
              bullets: z.array(z.string()).min(1),
              photos: z.array(
                z.object({
                  image: image(),
                  alt: z.string().min(8),
                })
              ),
            }),
            preserved: z
              .object({
                eyebrow: z.string(),
                headingHtml: z.string(),
                body: z.string(),
                image: image(),
                imageAlt: z.string().min(8),
              })
              .optional(),
            gallery: z.object({
              eyebrow: z.string(),
              headingHtml: z.string(),
              photographerCredit: z.string().min(3),
              photos: z
                .array(
                  z.object({
                    image: image(),
                    alt: z.string().min(8),
                  })
                )
                .min(1),
            }),
            summary: z.object({
              eyebrow: z.string(),
              headingHtml: z.string(),
              body: z.string(),
              kpis: z.array(kpiItemSchema).min(1),
              credits: z
                .array(
                  z.object({
                    role: z.string(),
                    name: z.string(),
                  })
                )
                .min(1),
            }),
          })
          .optional(),
      })
      .refine(
        (entry) => entry.status === 'coming_soon' || Boolean(entry.detail),
        'Ogni progetto pubblicato deve includere il blocco detail completo.'
      ),
});

const episodeSectionSchema = (image: () => any) =>
  z.discriminatedUnion('type', [
    z.object({
      type: z.literal('kpis'),
      bg: z.enum(['calcestruzzo', 'bianco']),
      items: z.array(kpiItemSchema).min(1),
      footnote: z.string().optional(),
    }),
    z.object({
      type: z.literal('intro-sign'),
      bg: z.enum(['bianco', 'calcestruzzo']),
      eyebrow: z.string(),
      headingHtml: z.string(),
      sign: z.enum(['austras', 'krupitis', 'auseklis', 'meness']),
      paragraphs: z.array(z.string()).min(1),
    }),
    z.object({
      type: z.literal('qa-chart'),
      bg: z.enum(['calcestruzzo', 'bianco']),
      eyebrow: z.string(),
      headingHtml: z.string(),
      chartVariant: z.enum(['card', 'outlined']),
      chartRows: z.array(barChartRowSchema).min(1),
      chartCaption: z.string().optional(),
      answerLabel: z.string().default('RISPOSTA'),
      answer: z.string(),
      source: z.string(),
    }),
    z.object({
      type: z.literal('qa-kpis'),
      bg: z.enum(['calcestruzzo', 'bianco']),
      eyebrow: z.string(),
      headingHtml: z.string(),
      items: z.array(kpiItemSchema).min(1),
      answerLabel: z.string().default('RISPOSTA'),
      answer: z.string(),
      source: z.string(),
    }),
    z.object({
      type: z.literal('split-steps-or-kpis'),
      bg: z.enum(['calcestruzzo', 'bianco']),
      eyebrow: z.string(),
      headingHtml: z.string(),
      paragraphs: z.array(z.string()).min(1),
      mutedNote: z.string().optional(),
      steps: z
        .array(
          z.object({
            num: z.string(),
            title: z.string(),
          })
        )
        .optional(),
      kpis: z.array(kpiItemSchema).optional(),
      footnote: z.string().optional(),
    }),
    z.object({
      type: z.literal('split-kv'),
      bg: z.enum(['grafite', 'calcestruzzo', 'bianco']),
      eyebrow: z.string(),
      headingHtml: z.string(),
      lead: z.string().optional(),
      rows: z
        .array(
          z.object({
            key: z.string(),
            value: z.string(),
          })
        )
        .min(1),
    }),
    z.object({
      type: z.literal('split-chart'),
      bg: z.enum(['calcestruzzo', 'bianco']),
      eyebrow: z.string(),
      headingHtml: z.string(),
      lead: z.string(),
      chartHeading: z.string(),
      chartRows: z.array(barChartRowSchema).min(1),
      chartCaption: z.string().optional(),
    }),
    z.object({
      type: z.literal('split-bullets'),
      bg: z.enum(['calcestruzzo', 'bianco']),
      eyebrow: z.string(),
      headingHtml: z.string(),
      bullets: z.array(z.string()).min(1),
    }),
    z.object({
      type: z.literal('split-numbered'),
      bg: z.enum(['calcestruzzo', 'bianco']),
      eyebrow: z.string(),
      headingHtml: z.string(),
      lead: z.string().optional(),
      accent: z.enum(['verde', 'terracotta']),
      items: z.array(z.string()).min(1),
    }),
    z.object({
      type: z.literal('cost-comparison'),
      bg: z.enum(['calcestruzzo', 'bianco']),
      eyebrow: z.string(),
      headingHtml: z.string(),
      lead: z.string(),
      compliantCard: z.object({
        tag: z.string(),
        lines: z.array(z.object({ label: z.string(), amount: z.string() })),
        netLabel: z.string(),
        netAmount: z.string(),
      }),
      informalCard: z.object({
        tag: z.string(),
        lines: z.array(z.object({ label: z.string(), amount: z.string() })),
        netLabel: z.string(),
        netAmount: z.string(),
      }),
      deltaCard: z.object({
        amount: z.string(),
        caption: z.string(),
      }),
      footnote: z.string(),
    }),
    z.object({
      type: z.literal('takeaway'),
      bg: z.enum(['grafite', 'verde']),
      eyebrow: z.string(),
      statementHtml: z.string(),
      disclaimer: z.string().optional(),
      nextTeaser: z.string().optional(),
    }),
    z.object({
      type: z.literal('sources'),
      bg: z.enum(['bianco', 'calcestruzzo']),
      eyebrow: z.string(),
      items: z
        .array(
          z.object({
            text: z.string(),
            url: z.string().url().optional(),
          })
        )
        .min(1),
    }),
    z.object({
      type: z.literal('ig-slides'),
      slides: z
        .array(
          z.object({
            image: image(),
            alt: z.string().min(6),
          })
        )
        .min(1),
    }),
  ]);

const episodi = defineCollection({
  loader: glob({ pattern: '*.json', base: './src/content/episodi' }),
  schema: ({ image }) =>
    z
      .object({
        series: z.enum(['krupitis', 'velns', 'meness']),
        episode: z.string().regex(/^\d{2}$/),
        slug: z.string().min(2),
        status: z.enum(['published', 'coming_soon']),
        title: z.string(),
        listTitle: z.string().optional(),
        featuredTeaser: z.string().optional(),
        featuredCover: image().optional(),
        featuredCoverAlt: z.string().optional(),
        detail: z
          .object({
            seoTitle: z.string(),
            seoDescription: z.string(),
            seriesEyebrow: z.string(),
            headingHtml: z.string(),
            lead: z.string(),
            heroCallout: z
              .object({
                value: z.string(),
                caption: z.string(),
              })
              .optional(),
            meta: z.array(
              z.object({
                label: z.string(),
                value: z.string(),
              })
            ),
            sections: z.array(episodeSectionSchema(image)).min(1),
          })
          .optional(),
      })
      .refine(
        (entry) => entry.status === 'coming_soon' || Boolean(entry.detail),
        'Ogni episodio pubblicato deve includere il blocco detail completo.'
      ),
});

export const collections = {
  progetti,
  episodi,
};
