import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { CalculatePayrunInput } from '../application/CalculatePayrunUseCase.js';
import { CalculatePayrunRequestSchema } from '../application/schemas.js';

const CategoryTotalExpectationSchema = z.object({
  minutes: z.number().int(),
  amountMinor: z.number().int(),
});

export const GoldenFixtureExpectedSchema = z.object({
  grossPayMinor: z.number().int(),
  totalWorkedMinutes: z.number().int().nonnegative(),
  totalUnworkedHolidayMinutes: z.number().int().nonnegative(),
  totalsByCategory: z.record(z.string(), CategoryTotalExpectationSchema),
  requiredRuleIds: z.array(z.string().min(1)).optional(),
});

export const GoldenFixtureSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  input: CalculatePayrunRequestSchema,
  expected: GoldenFixtureExpectedSchema.optional(),
});

export interface GoldenFixtureExpected {
  readonly grossPayMinor: number;
  readonly totalWorkedMinutes: number;
  readonly totalUnworkedHolidayMinutes: number;
  readonly totalsByCategory: Readonly<
    Record<string, { readonly minutes: number; readonly amountMinor: number }>
  >;
  readonly requiredRuleIds?: readonly string[];
}

export interface GoldenFixture {
  readonly name: string;
  readonly description?: string;
  readonly input: CalculatePayrunInput;
  readonly expected?: GoldenFixtureExpected;
}

/**
 * Loads and validates a single JSON fixture file.
 * Supports both fixture envelopes ({ name, input, expected? }) and raw CalculatePayrunInput payloads.
 */
export function loadFixtureFile(filePath: string): GoldenFixture {
  const resolved = path.resolve(filePath);
  const rawText = fs.readFileSync(resolved, 'utf8');
  const parsedJson: unknown = JSON.parse(rawText);

  if (
    typeof parsedJson === 'object' &&
    parsedJson !== null &&
    'input' in parsedJson
  ) {
    const validated = GoldenFixtureSchema.parse(parsedJson);
    return {
      name: validated.name,
      description: validated.description,
      input: validated.input as CalculatePayrunInput,
      expected: validated.expected,
    };
  }

  const validatedInput = CalculatePayrunRequestSchema.parse(parsedJson);
  return {
    name: path.basename(resolved, path.extname(resolved)),
    input: validatedInput as CalculatePayrunInput,
  };
}

/**
 * Loads all .json fixture files from a directory in deterministic lexicographical order.
 */
export function loadFixturesFromDirectory(dirPath: string): GoldenFixture[] {
  const resolvedDir = path.resolve(dirPath);
  const entries = fs
    .readdirSync(resolvedDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  return entries.map((fileName) => loadFixtureFile(path.join(resolvedDir, fileName)));
}
