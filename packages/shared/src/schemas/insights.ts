import { z } from 'zod';
import { isoDateSchema } from './common';

export const insightsQuerySchema = z.object({
  narrative: z.enum(['true', 'false']).optional(),
});

export const detectedPatternSchema = z.object({
  key: z.string(),
  description: z.string(),
  type: z.enum(['income', 'expense']),
  categoryId: z.uuid().nullable(),
  frequency: z.enum(['monthly', 'weekly', 'yearly']),
  approxDay: z.int(),
  averageAmount: z.int(),
  minAmount: z.int(),
  maxAmount: z.int(),
  isVariable: z.boolean(),
  lastAmount: z.int(),
  lastDate: isoDateSchema,
  nextEstimatedDate: isoDateSchema,
  occurrences: z.int(),
  alreadyRegistered: z.boolean(),
  estimated: z.literal(true),
});

export const insightsResponseSchema = z.object({
  month: z.string(),
  currentIncome: z.int(),
  currentExpense: z.int(),
  recurringPatterns: z.array(detectedPatternSchema),
  behavior: z.object({
    categorySpikes: z.array(
      z.object({
        categoryId: z.string(),
        categoryName: z.string(),
        currentAmount: z.int(),
        averagePrevious: z.int(),
        deltaAmount: z.int(),
        increasePct: z.int(),
      }),
    ),
    recurringIncreases: z.array(
      z.object({
        description: z.string(),
        previousAverage: z.int(),
        lastAmount: z.int(),
        deltaAmount: z.int(),
        increasePct: z.int(),
      }),
    ),
    outliers: z.array(
      z.object({
        id: z.string(),
        date: isoDateSchema,
        description: z.string(),
        categoryName: z.string(),
        amount: z.int(),
        categoryAverage: z.int(),
      }),
    ),
    incomeCommitmentPct: z.int().nullable(),
    subscriptionsTotal: z.int(),
  }),
  narrative: z.string().nullable(),
});
export type InsightsResponse = z.infer<typeof insightsResponseSchema>;

export const simulateScenarioBodySchema = z.object({
  label: z.string().trim().min(1).max(80).default('Simulação'),
  months: z.coerce.number().int().min(1).max(12).default(6),
  monthlyExpenseDelta: z.int().min(0).max(100_000_000).default(0),
  monthlyIncomeDelta: z.int().min(0).max(100_000_000).default(0),
  oneTimeExpense: z.int().min(0).max(100_000_000).default(0),
  oneTimeMonth: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .optional(),
});
export type SimulateScenarioBody = z.input<typeof simulateScenarioBodySchema>;

export const simulateScenarioResponseSchema = z.object({
  label: z.string(),
  months: z.array(
    z.object({
      month: z.string(),
      income: z.int(),
      expense: z.int(),
      openingBalance: z.int(),
      closingBalance: z.int(),
      estimated: z.literal(true),
    }),
  ),
  lowestBalance: z.int(),
  endBalance: z.int(),
  baseEndBalance: z.int(),
  deltaEndBalance: z.int(),
  negativeMonths: z.array(z.string()),
  monthlySavingsCapacity: z.int(),
  estimated: z.literal(true),
});
export type SimulateScenarioResponse = z.infer<typeof simulateScenarioResponseSchema>;
