import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CalculatePayrunUseCase } from '../application/CalculatePayrunUseCase.js';
import { loadFixtureFile } from './FixtureLoader.js';

export interface CliResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export function runCli(
  argv: readonly string[],
  useCase: CalculatePayrunUseCase = new CalculatePayrunUseCase(),
): CliResult {
  const flags = new Set(argv.filter((a) => a.startsWith('--')));
  const positional = argv.filter((a) => !a.startsWith('--'));
  const filePath = positional[0];

  if (!filePath || flags.has('--help')) {
    return {
      exitCode: filePath ? 0 : 1,
      stdout: '',
      stderr:
        'Usage: npm run cli -- <path-to-fixture-or-payload.json> [--summary]\n' +
        'Example: npm run cli -- fixtures/ca-8h-12h-7th-day.json',
    };
  }

  try {
    const fixture = loadFixtureFile(filePath);
    const output = useCase.execute(fixture.input);

    if (flags.has('--summary')) {
      const lines = [
        `Fixture: ${fixture.name}`,
        `Employee: ${output.employeeId} | Jurisdiction: ${output.jurisdictionId}`,
        `Gross Pay: ${output.grossPay.formatted} ${output.currency} (${output.grossPay.minorUnits} minor)`,
        `Worked Minutes: ${output.totalWorkedMinutes} | Unworked Holiday Minutes: ${output.totalUnworkedHolidayMinutes}`,
        'Categories:',
        ...Object.entries(output.totalsByCategory).map(
          ([cat, tot]) => `  - ${cat}: ${tot.minutes}m (${tot.amountMinor} minor)`,
        ),
      ];
      return { exitCode: 0, stdout: `${lines.join('\n')}\n`, stderr: '' };
    }

    return {
      exitCode: 0,
      stdout: `${JSON.stringify(output, null, 2)}\n`,
      stderr: '',
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      exitCode: 1,
      stdout: '',
      stderr: `Error: ${message}\n`,
    };
  }
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  const result = runCli(process.argv.slice(2));
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  process.exitCode = result.exitCode;
}
