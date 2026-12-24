import type {
  LocalMinimumWage,
  LocalMinimumWageTier,
  LocalWageRules,
  MinimumWageStep,
} from '../value-objects/PolicyConfig.js';
import { DomainValidationError } from '../types.js';

/** Rates that change once a year on the same date, one per year. Repeat a rate that a year left unchanged. */
const yearly = (monthDay: string, firstYear: number, rates: readonly number[]): LocalMinimumWageTier => ({
  minimumEmployees: 1,
  schedule: rates.map((hourlyMinor, i) => ({ effectiveDate: `${firstYear + i}-${monthDay}`, hourlyMinor })),
});
/** Rates from January 1, 2026, and each January 1 after. */
const january = (...rates: number[]) => yearly('01-01', 2026, rates);
/** Rates from July 1, 2025, and each July 1 after. */
const july = (...rates: number[]) => yearly('07-01', 2025, rates);
const fromEmployees = (minimumEmployees: number, tier: LocalMinimumWageTier): LocalMinimumWageTier => ({
  ...tier,
  minimumEmployees,
});

/** The day before a date's next anniversary, when the locality adjusts again. */
function dayBeforeAnniversary(date: string): string {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCFullYear(next.getUTCFullYear() + 1);
  next.setUTCDate(next.getUTCDate() - 1);
  return next.toISOString().slice(0, 10);
}

function locality(
  code: string,
  name: string,
  rates: LocalMinimumWageTier | readonly [LocalMinimumWageTier, ...LocalMinimumWageTier[]],
  source: string,
  tipCreditSchedule?: readonly MinimumWageStep[],
): LocalMinimumWage {
  const rulePrefix = code.replace(/^US-/, '').replaceAll('-', '_');
  const tiers = 'schedule' in rates ? [rates] : rates;
  return {
    code,
    name,
    jurisdictionId: code.slice(0, 5),
    ruleId: `${rulePrefix}_MINIMUM_WAGE`,
    tiers,
    ratesKnownThrough: dayBeforeAnniversary(tiers[0]!.schedule.at(-1)!.effectiveDate),
    source,
    ...(tipCreditSchedule
      ? { tipCredit: { ruleId: `${rulePrefix}_TIP_CREDIT`, schedule: tipCreditSchedule } }
      : {}),
  };
}

/** General rates for all industries; sources checked 2026-12-24, see COMPLIANCE_NOTES.md section 7. */
const LOCALITIES: readonly LocalMinimumWage[] = [
  locality('US-CA-ALAMEDA', 'Alameda', july(1746, 1776), 'https://www.alamedaca.gov/Departments/Community-Development/Minimum-Wage'),
  locality('US-CA-BELMONT', 'Belmont', january(1895, 1960), 'https://www.belmont.gov/our-city/frequently-asked-questions/mmwage'),
  locality('US-CA-BERKELEY', 'Berkeley', july(1918, 1961), 'https://berkeleyca.gov/doing-business/operating-berkeley/workforce-standards-and-enforcement'),
  locality('US-CA-BURLINGAME', 'Burlingame', january(1786, 1847), 'https://burlingame.org/307/Minimum-Wage-Information'),
  locality('US-CA-CUPERTINO', 'Cupertino', january(1870, 1925), 'https://www.cupertino.org/our-city/city-news/cupertino-minimum-wage'),
  locality('US-CA-DALY-CITY', 'Daly City', january(1750, 1810), 'https://www.dalycity.org/388/Minimum-Wage'),
  locality('US-CA-EAST-PALO-ALTO', 'East Palo Alto', january(1790, 1850), 'https://www.ci.east-palo-alto.ca.us/econdev/page/local-minimum-wage'),
  locality('US-CA-EL-CERRITO', 'El Cerrito', january(1882, 1936), 'https://www.elcerrito.gov/940/Minimum-Wage-Ordinance'),
  locality('US-CA-EMERYVILLE', 'Emeryville', july(1990, 2034), 'https://www.emeryville.org/Services/Business/Labor-Standards/Minimum-Wage-Ordinance'),
  locality('US-CA-FOSTER-CITY', 'Foster City', january(1785, 1836), 'https://www.fostercity.org/citymanager/page/city-foster-city-minimum-wage-ordinance'),
  locality('US-CA-FREMONT', 'Fremont', july(1775, 1805), 'https://www.fremont.gov/business/minimum-wage'),
  locality('US-CA-HALF-MOON-BAY', 'Half Moon Bay', january(1791, 1852), 'https://www.halfmoonbay.gov/659/Minimum-Wage'),
  locality(
    'US-CA-HAYWARD',
    'Hayward',
    [
      january(1690, 1740),
      fromEmployees(26, january(1779, 1839)),
    ],
    'https://www.hayward-ca.gov/local-minimum-wage',
  ),
  locality('US-CA-LOS-ALTOS', 'Los Altos', january(1870, 1925), 'https://www.losaltosca.gov/511/Minimum-Wage'),
  locality('US-CA-LOS-ANGELES', 'City of Los Angeles', july(1787, 1842), 'https://wagesla.lacity.org/'),
  locality('US-CA-LOS-ANGELES-COUNTY', 'Los Angeles County (unincorporated)', july(1781, 1847), 'https://dcba.lacounty.gov/minimum-wage/'),
  locality(
    'US-CA-MALIBU',
    'Malibu',
    // The July 2025 increase was suspended by the city council.
    {
      minimumEmployees: 1,
      schedule: [
        { effectiveDate: '2024-07-01', hourlyMinor: 1727 },
        { effectiveDate: '2026-07-01', hourlyMinor: 1791 },
      ],
    },
    'https://www.malibucity.org/793/Minimum-Wage',
  ),
  locality('US-CA-MENLO-PARK', 'Menlo Park', january(1755, 1805), 'https://www.menlopark.gov/Government/Departments/City-Managers-Office/Economic-development/Local-minimum-wage-ordinance'),
  locality('US-CA-MILPITAS', 'Milpitas', july(1820, 1850), 'https://www.milpitas.gov/688/Minimum-Wage'),
  locality('US-CA-MOUNTAIN-VIEW', 'Mountain View', january(1970, 2025), 'https://econdev.mountainview.gov/resources/city-minimum-wage?locale=en'),
  locality(
    'US-CA-NOVATO',
    'Novato',
    [
      january(1690, 1740),
      fromEmployees(26, january(1746, 1797)),
      fromEmployees(100, january(1773, 1825)),
    ],
    'https://www.novato.gov/business/novato-minimum-wage',
  ),
  locality('US-CA-OAKLAND', 'Oakland', january(1734, 1785), 'https://www.oaklandca.gov/Government/Departments/Workplace-Employment-Standards/Download-Minimum-Wage-and-Hotel-Wage-Posters'),
  locality('US-CA-PALO-ALTO', 'Palo Alto', january(1870, 1925), 'https://www.paloalto.gov/Business/Minimum-Wage'),
  locality('US-CA-PASADENA', 'Pasadena', july(1804, 1857), 'https://www.cityofpasadena.net/planning/code-compliance/minimum-wage-ordinance/'),
  locality('US-CA-PETALUMA', 'Petaluma', january(1831, 1893), 'https://cityofpetaluma.org/minimum-wage/'),
  locality('US-CA-REDWOOD-CITY', 'Redwood City', january(1865, 1930), 'https://www.redwoodcity.org/departments/city-manager/city-manager-s-initiatives/local-minimum-wage'),
  locality('US-CA-RICHMOND', 'Richmond', january(1918, 1961), 'https://www.ci.richmond.ca.us/2615/Minimum-Wage-Ordinance'),
  locality('US-CA-SAN-CARLOS', 'San Carlos', january(1775, 1835), 'https://www.cityofsancarlos.org/business/minimum_wage.php'),
  locality('US-CA-SAN-DIEGO', 'City of San Diego', january(1775, 1835), 'https://www.sandiego.gov/compliance/minimum-wage'),
  locality('US-CA-SAN-FRANCISCO', 'San Francisco', july(1918, 1961), 'https://sf.gov/information/understanding-minimum-wage-ordinance'),
  locality('US-CA-SAN-JOSE', 'San Jose', january(1845, 1900), 'https://www.sanjoseca.gov/your-government/departments-offices/public-works/labor-compliance/minimum-wage-ordinance'),
  locality('US-CA-SAN-MATEO', 'City of San Mateo', january(1860, 1925), 'https://www.cityofsanmateo.org/3278/Minimum-Wage'),
  locality('US-CA-SAN-MATEO-COUNTY', 'San Mateo County (unincorporated)', january(1795, 1858), 'https://www.smcgov.org/ceo/minimum-wage-increase-unincorporated-areas'),
  locality('US-CA-SANTA-CLARA', 'City of Santa Clara', january(1870, 1925), 'https://www.santaclaraca.gov/our-city/government/governance/city-initiatives/minimum-wage-ordinance'),
  locality('US-CA-SANTA-MONICA', 'Santa Monica', july(1781, 1847), 'https://www.santamonica.gov/minimum-wage'),
  locality('US-CA-SANTA-ROSA', 'Santa Rosa', january(1821, 1883), 'https://www.srcity.org/3164/Minimum-Wage'),
  locality(
    'US-CA-SONOMA',
    'City of Sonoma',
    [
      january(1738, 1797),
      fromEmployees(26, january(1847, 1910)),
    ],
    'https://www.sonomacity.org/wages/',
  ),
  locality('US-CA-SOUTH-SAN-FRANCISCO', 'South San Francisco', january(1815, 1875), 'https://www.ssfca.gov/Departments/City-Manager/Local-Minimum-Wage'),
  locality('US-CA-SUNNYVALE', 'Sunnyvale', january(1950, 2005), 'https://www.sunnyvale.ca.gov/business-and-development/your-business-center/minimum-wage'),
  locality('US-CA-WEST-HOLLYWOOD', 'West Hollywood', january(2025, 2094), 'https://www.weho.org/business/operate-your-business/minimum-wage'),

  // Boulder, Boulder County and Denver use the state tip credit; Edgewater sets a larger one.
  locality('US-CO-BOULDER', 'City of Boulder', january(1682, 1817), 'https://bouldercolorado.gov/local-minimum-wage'),
  locality('US-CO-BOULDER-COUNTY', 'Boulder County (unincorporated)', january(1682, 1743), 'https://bouldercounty.gov/departments/commissioners/local-minimum-wage/'),
  locality('US-CO-DENVER', 'Denver', january(1929, 1984), 'https://denvergov.org/Government/Agencies-Departments-Offices/Agencies-Departments-Offices-Directory/Auditors-Office/Denver-Labor/Citywide-Minimum-Wage/Minimum-Wage'),
  locality('US-CO-EDGEWATER', 'Edgewater', january(1817, 1984), 'https://www.edgewaterco.gov/doing-business/minimum-wage', january(467, 615).schedule),
];

export const LOCAL_MINIMUM_WAGES: Readonly<Record<string, LocalMinimumWage>> = Object.fromEntries(
  LOCALITIES.map((l) => [l.code, l]),
);

/** Looks up a locality for a pay run and picks the rates for the employer's size. */
export function resolveLocalWageRules(
  code: string,
  jurisdictionId: string,
  employerSize: number | undefined,
): LocalWageRules {
  const local = Object.hasOwn(LOCAL_MINIMUM_WAGES, code) ? LOCAL_MINIMUM_WAGES[code] : undefined;
  if (!local) {
    const supported = LOCALITIES.filter((l) => l.jurisdictionId === jurisdictionId).map((l) => l.code);
    throw new DomainValidationError(
      `Unsupported localityCode: "${code}". Supported in ${jurisdictionId}: ${supported.join(', ') || 'none'}. For other places, give policyOverrides.minimumWage`,
    );
  }
  if (local.jurisdictionId !== jurisdictionId) {
    throw new DomainValidationError(
      `localityCode "${code}" is in ${local.jurisdictionId}, but jurisdictionCode is "${jurisdictionId}"`,
    );
  }
  let tier = local.tiers[0]!;
  if (local.tiers.length > 1) {
    if (employerSize === undefined || !Number.isSafeInteger(employerSize) || employerSize < 1) {
      throw new DomainValidationError(
        `The ${local.name} minimum wage depends on employer size: give employerSize, the total number of employees (at least 1)`,
      );
    }
    tier = local.tiers.filter((t) => t.minimumEmployees <= employerSize).at(-1)!;
  }
  return {
    code,
    name: local.name,
    minimumWage: { ruleId: local.ruleId, schedule: tier.schedule },
    ratesKnownThrough: local.ratesKnownThrough,
    ...(local.tipCredit ? { tipCredit: local.tipCredit } : {}),
  };
}
