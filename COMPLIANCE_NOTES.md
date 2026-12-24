# Compliance Notes & Legal Disclaimer

> **Statutory Baseline Year / Last Reviewed:** `2026 Baseline — Last Reviewed: December 2026`
>
> **IMPORTANT DISCLAIMER:** The jurisdiction presets, policy evaluators, and calculation rules in this repository (`US-FLSA`, `US-CA`, `US-NV`, `US-AK`, `US-CO`, `PR`, holiday credit rules, and override hooks) are **configurable engineering models** intended for software architecture, domain-driven design, and automated testing. **They do not constitute legal, tax, accounting, or payroll compliance advice.**
>
> Wage-and-hour laws change frequently and depend on employer size, industry, collective bargaining agreements (CBAs), employee exempt/non-exempt classification, local ordinances, and administrative guidance. Before using any payroll calculation logic in production, consult qualified employment counsel and a certified payroll professional.

## Modeling Scope & Key Assumptions

1. **US Federal FLSA (`US-FLSA`) & Multi-Rate Regular Rate**
   - Models the baseline 40-hour workweek 1.5x overtime threshold for non-exempt employees, hourly or salaried (section 8), enforced independently per workweek (no cross-week averaging across biweekly pay periods).
   - Excludes unworked holiday and PTO hours from overtime hour accumulation by default (`unworkedHolidayCountsTowardOvertime: false`, `ptoCountsTowardOvertime: false`).
   - Implements **FLSA 29 CFR §778.115 multi-rate weighted-average regular rate** per workweek when shifts carry distinct hourly rates (`WorkInterval.hourlyRateMinor` / `rateCode`), and optionally includes unworked holiday pay in the regular-rate numerator when `unworkedHolidayIncludedInRegularRate: true`. Emits a `WEIGHTED_AVERAGE_REGULAR_RATE` `POLICY_DECISION` audit entry whenever blended regular-rate pricing applies.
   - **Nondiscretionary bonuses (29 CFR §778.208-.210):** a bonus passed in `bonuses` is paid as a `NONDISCRETIONARY_BONUS` line and included in the regular rate of every workweek listed in `earnedWorkweekKeys`. The extra overtime it creates is paid as `BONUS_OVERTIME_TRUE_UP` lines: allocated bonus / all hours worked in the week x (multiplier - 1) per overtime hour. Because the overtime premium is linear in the regular rate, this equals recomputing the week with the bonus in the numerator.
     - A bonus earned over several weeks is spread equally per week (`EQUAL_PER_WEEK`, default) or per hour worked (`EQUAL_PER_HOUR`), per §778.209(b). Weeks that fall before this pay run are trued up retroactively.
     - The engine stores nothing, so the caller supplies earlier weeks in `priorWorkweeks`. Every statement returns `workweekHours` for exactly this purpose; for a workweek split across two pay periods, use the later statement, which includes the carry-in hours. A bonus week with no hours supplied is rejected rather than silently skipped.
     - **Percentage of total earnings (§778.210):** `bonusType: 'PERCENT_OF_TOTAL_EARNINGS'` with `percentOfEarnings` (above 0, at most 100). The engine computes the bonus as that percentage of each earned week's straight-time and overtime earnings and pays no true-up, since the percentage of the overtime pay already is the overtime on the bonus (rule `FLSA_778_210_PERCENT_OF_TOTAL_EARNINGS`; DOL opinion letter FLSA2026-6 confirms the method). The base (`totalEarningsMinor`) counts straight time and overtime for hours worked, including carry-in hours from the earlier pay period and true-ups of other bonuses paid in the same run, and leaves out pay excluded from the regular rate (PTO, unworked holiday pay unless `unworkedHolidayIncludedInRegularRate`, worked-holiday premium of 1.5x or more beyond the overtime it covers), as FLSA2026-6 footnote 6 requires. Holiday credit offsets are not deducted from the base, because the credited premium is itself overtime compensation. A prior week the bonus covers must carry `totalEarningsMinor`.
     - **California:** the same method applies to percentage bonuses (*Lemm v. Ecolab*, Cal. Ct. App. 2023, held a bonus figured on total earnings including overtime owes no further overtime).
     - **Holiday premium credit (§7(h)(2), §778.202(c), §778.219):** under `OFFSET_WEEKLY_OT` with a creditable (`>= 1.5x`) premium, worked-holiday premium a week left unused after offsetting its own overtime is credited against the bonus true-up on that week's creditable overtime hours (the categories the holiday policy allows, plus holiday hours whose premium absorbed overtime). The credit is capped at both the unused premium and the true-up on creditable hours, rounded down to the cent, and appears as a `HOLIDAY_CREDIT_OFFSET` line (rule `FLSA_7H2_HOLIDAY_CREDIT_VS_BONUS_OVERTIME`). Credit stays within the workweek, matching the existing holiday credit. California *Alvarado* true-ups are not credited (an audit entry says so); holiday credit applies only to overtime figured by the FLSA method.
     - Each statement's `workweekHours` now also carries `totalEarningsMinor`, `unusedHolidayCreditMinor` and per-multiplier `creditableMinutes` (the last two only under `OFFSET_WEEKLY_OT`). `revisedPriorWorkweeks` returns the prior weeks the run changed; the caller stores them in place of the old records so one week's holiday credit is never used twice.
     - Not modeled: discretionary bonuses and gifts (excluded from the regular rate, so not passed in); crediting holiday premium from one workweek against bonus overtime in another; percentage bonuses figured on straight-time earnings only (pass these as `PRODUCTION` with an amount, which trues them up).
   - **Shift differentials, commissions, piece rates, service charges and tips** (`additionalEarnings`, sources checked 2026-12-24):

     | Pay | In the regular rate? | Source |
     | --- | --- | --- |
     | Shift differential | Yes | [29 CFR 778.207](https://www.law.cornell.edu/cfr/text/29/778.207) |
     | Commission, weekly or deferred | Yes | [29 CFR 778.117-.120](https://www.ecfr.gov/current/title-29/subtitle-B/chapter-V/subchapter-B/part-778) |
     | Piece rate | Yes | [29 CFR 778.111](https://www.law.cornell.edu/cfr/text/29/778.111) |
     | Mandatory service charge | Yes: it is not a tip, so it counts like other wages | [29 CFR 531.55](https://www.law.cornell.edu/cfr/text/29/531.55) |
     | Tips | No, customers pay them | [29 CFR 531.60](https://www.law.cornell.edu/cfr/text/29/531.60), [CA DLSE](https://dir.ca.gov/dlse/faq_tipsandgratuities.htm) |
     | Tip credit taken by the employer | Yes, although it is not paid | [29 CFR 531.60](https://www.law.cornell.edu/cfr/text/29/531.60) |

     - The extra overtime is the week's earnings / all hours worked x (multiplier - 1) per overtime hour. [Colorado](https://www.law.cornell.edu/regulations/colorado/7-CCR-1103-1-1) (Rule 1.8) and [Alaska](https://regulations.justia.com/states/alaska/title-8/part-1/chapter-15/article-2/section-8-aac-15-100) (8 AAC 15.100) follow the same approach. Nevada and Puerto Rico rules on this were not separately confirmed; the federal method is used.
     - **Tip credit maximum:** $5.12 federal, $3.02 Colorado, $8.37 Puerto Rico; none in California, Nevada or Alaska ([US DOL](https://dol.gov/agencies/whd/state/minimum-wage/tipped), revised 2026-11-05). Replace it with the `tipCredit` override, e.g. for a Colorado city with its own rule. Whether the employee qualifies as tipped, and tip pooling, are not checked.
     - Tips must cover the credit, and output pay must cover minimum wage, in each workweek as given. For a workweek that continues into the next pay period, only the days given so far are compared.
     - A workweek split over two pay periods is settled for the whole week: overtime already paid on the earlier earnings is deducted, and never clawed back if later hours lower the rate.
     - `paidByOutput` hours are assumed to be covered by the output pay, including overtime hours at straight time. A holiday premium on them is rejected, because they have no hourly rate.
     - Nevada's daily overtime gate compares the base hourly rate only, so additional earnings never switch daily overtime off.
     - Weekend or holiday pay at 1.5x or more may be excludable under FLSA section 7(e)(6); do not enter it as a differential.
     - Not modeled: percentage differentials (convert to an hourly amount), the section 7(i) retail commission exemption and its state versions, the section 7(g) piece-rate alternative, and hourly guarantees against piece earnings (778.111(b)).
   - Does **not** model fluctuating workweek arrangements: a salary always covers a fixed number of hours (section 8).
   - Supports configurable `StateLocalOverrideHooks` and `EmployerCoverageOverride` for layering state, municipal, or CBA rules on top of the federal baseline.

2. **California (`US-CA`)**
   - Models daily 1.5x (>8h), daily 2.0x (>12h), weekly 1.5x (>40h straight-time without pyramiding), and 7th consecutive workday in a workweek (1.5x up to 8h, 2.0x above 8h), including an illustrative small-schedule exemption (`<= 30h/week` and `<= 6h/day`, modeled after Labor Code §556). The 7th-day streak resets cleanly at each workweek boundary.
   - Supports `AlternativeWorkweekConfig` (`CA_4X10_ALTERNATIVE_WORKWEEK`) for approved 4/10 schedules:
     - Scheduled workdays: up to 10h straight-time, >10h to 12h at 1.5x, >12h at 2.0x.
     - **Unscheduled workday tier rules:** Supports both count-based (`scheduledWorkdaysPerWeek: 4`) and explicit weekday schedules (`scheduledDaysOfWeek: [1, 2, 3, 4]`), applying `unscheduledDayTiers` (1.5x for the first 8h via `CA_ALT_WORKWEEK_UNSCHEDULED_DAY_OT_8H` and 2.0x after 8h via `CA_ALT_WORKWEEK_UNSCHEDULED_DAY_DT_OVER_8H`) without pyramiding into weekly OT.
     - Actual California alternative workweek schedules require formal secret-ballot employee elections and DLSE filing under applicable IWC Wage Orders.
   - **Flat-sum bonuses** (`bonusType: 'FLAT_SUM'`) follow *Alvarado v. Dart Container* (Cal. 2018), rule `CA_ALVARADO_FLAT_SUM_BONUS`: the bonus is divided by non-overtime hours only and paid at the full overtime multiplier (1.5x or 2.0x) on overtime hours. Production bonuses use the FLSA method. If a week has no non-overtime hours, the FLSA method is used and the audit entry says so. For a multi-week flat-sum bonus allocated `EQUAL_PER_HOUR`, the split between weeks is by all worked hours. Disable with the `flatSumBonusOvertime: null` override.
   - **Additional earnings:** a flat amount per shift is priced like a flat-sum bonus, because [*Alvarado*](https://scocal.stanford.edu/opinion/alvarado-v-dart-container-corp-california-34567) concerned a fixed $15 per weekend shift. Hourly differentials, commissions and piece rates divide by all hours worked; *Alvarado* (footnote 5) left those open, and [DLSE](https://dir.ca.gov/dlse/FAQ_overtime.htm) allows total earnings / total hours for piece and commission pay. They also raise meal, rest and reporting-time pay (`EARNINGS_PREMIUM_TRUE_UP`); that extends *Ferra* and should be confirmed with counsel.
     - **Piece-rate rest and nonproductive time is not checked.** [Labor Code 226.2](https://california.public.law/codes/labor_code_section_226.2) requires separate hourly pay for it: enter that time as its own hourly entries, with rest periods at no less than the week's average hourly rate.
     - The engine compares output pay with minimum wage over the workweek. California may require it for each hour worked, so review low piece or commission weeks.
   - **Break and shift premiums** (`shiftPremiums`, sources checked 2026-12-23). Each is its own pay line. None are hours worked, so they do not change overtime or `totalEarningsMinor`. A shift belongs to the date it began, including one that runs past midnight; an entry starting on the next date joins it when the gap is 60 minutes or less.

     | Premium | When it is owed | Amount | Source |
     | --- | --- | --- | --- |
     | Meal period (`CA_MEAL_PERIOD_PREMIUM`) | No 30-minute meal begun by the end of the 5th hour of work (when over 5h is worked), or no second by the end of the 10th (over 10h). At most one a day | 1h at the regular rate | [DLSE](https://www.dir.ca.gov/dlse/faq_mealperiods.htm), [*Donohue v. AMN*](https://www4.courts.ca.gov/opinions/archive/S253677.PDF) |
     | Rest period (`CA_REST_PERIOD_PREMIUM`) | `missedRestPeriod` is reported and at least 3.5h was worked. At most one a day, on top of a meal premium | 1h at the regular rate | [DLSE](https://www.dir.ca.gov/dlse/faq_restperiods.htm), [*UPS v. Superior Court*](https://calemploymentlawupdate.proskauer.com/2011/03/two-onehour-premium-payments-may-be-owed-per-day-for-missed-meal-and-rest-periods/) |
     | Split shift (`CA_SPLIT_SHIFT_PREMIUM`) | An unpaid gap over 1h within a workday | Minimum wage x (hours + 1), less straight-time wages for the day, if positive | [DLSE](https://www.dir.ca.gov/dlse/split_shift.htm), [DLSE letter 2002-12-11](https://www.dir.ca.gov/dlse/opinions/2002-12-11.pdf), [*Aleman v. AirTouch*](https://law.justia.com/cases/california/court-of-appeal/2011/b231142.html) |
     | Reporting time (`CA_REPORTING_TIME_PAY`) | Reported for work and worked less than half of `scheduledMinutes`; or reported a second time and worked under 2h | Up to half the scheduled day, at least 2h and at most 4h, less hours worked; second report: up to 2h | [DLSE](https://www.dir.ca.gov/dlse/faq_reportingtimepay.htm) |

     - **Meal periods are judged from the entries by default.** An unbroken entry over 5 hours owes a premium. *Donohue* holds that time records showing noncompliant meals raise a rebuttable presumption of a violation, and that meal punches may not be rounded. If the time source does not record meals, state `mealPeriod: 'PROVIDED'` per workday or turn the rule off with `shiftPremiums: { mealPeriod: null }`.
     - `waivedMealPeriods` is honored only within the legal limits (first: up to 6h worked; second: up to 12h and only if the first was not waived). `mealPeriod: 'PROVIDED'` covers an employee who chose to skip or delay a meal and a valid on-duty meal agreement.
     - **Regular rate:** meal, rest and reporting-time pay use the workweek's regular rate. Under [*Ferra v. Loews*](https://www4.courts.ca.gov/opinions/archive/S259172.PDF) that includes nondiscretionary bonuses, so a bonus adds a `BONUS_PREMIUM_TRUE_UP` line (rule `CA_FERRA_BONUS_IN_PREMIUM_RATE`) for the premium hours of each week it was earned in, prior weeks included (`premiumPayMinutes`, `premiumPayMinor` in `workweekHours`).
     - **Engineering readings to confirm with counsel:** *Ferra* does not say how a flat-sum bonus is divided for a premium hour; the engine uses the same *Alvarado* divisor as overtime (the higher result). It extends *Ferra* to reporting time pay, and a percentage bonus raises premium pay by the same percentage. Overtime pay is not credited against a split shift premium, because *Aleman* does not address it. The DLSE sources say these payments are not hours worked; their exclusion from the federal regular rate was not separately confirmed.
     - Whether a gap was "established by the employer", whether a rest period was missed, the schedule, and second reports cannot be seen in time entries: supply them in `workdays`.
     - Split-shift pay needs a minimum wage. With `minimumWage: null` it is not figured, and the audit trail says so. The rate of the `localityCode` is used where it is higher; on a day worked in several places, the extra hour is at the highest of their rates.
   - Not modeled: industry-specific Wage Order exceptions (e.g. health care second-meal waivers, construction, motion picture meal timing), heat recovery periods, lactation breaks, and on-call reporting (*Ward v. Tilly's*), which must be entered as a report for work.

3. **Nevada (`US-NV`)**
   - Models the statutory wage-threshold eligibility gate (`regularRate < 1.5 * minWage`) using an illustrative 2026-2027 baseline `$12.00/hr` minimum wage (`$18.00/hr` threshold). Employers must keep `minWageHourlyMinor` synchronized with current Nevada statutory rates and applicable health-benefit rules.
   - Supports both `ROLLING_24H` shift-anchored workday windows (default) and a `CALENDAR_WORKDAY` midnight-reset toggle (`withMidnightResetToggle`).
   - Supports `NV_4X10_ALTERNATIVE_WORKWEEK` for mutual 4/10 schedule agreements (modeled after NRS 608.018(2)(b)).

4. **Alaska (`US-AK`), Colorado (`US-CO`), and Puerto Rico (`PR`)**
   - `US-AK`: Models 8h/day 1.5x and 40h/week 1.5x, with optional `EmployerCoverageOverride` for small-employer thresholds (e.g., `< 4` employees).
   - `US-CO`: Models COMPS Order 12h/day 1.5x, 40h/week 1.5x, and 1.5x after 12 consecutive hours regardless of workday or midnight boundaries (`CO_CONSECUTIVE_12H_OT`, Rule 4.1.1). Gaps of up to 60 minutes between entries (`breakToleranceMinutes`, e.g. a duty-free meal period) are not counted but do not break the run; longer gaps start a new run. Hours already at a daily premium are not paid twice. Rest/meal period premium rules are not modeled.
   - `PR`: Models 8h/day 1.5x, 40h/week 1.5x, and 7th consecutive rest-day 1.5x (legacy pre-2017 hire 2.0x tiers can be configured via `applyJurisdictionOverrides`).

5. **Holiday & Premium Pay Credit Rules**
   - Holiday pay is generally a matter of employer policy or CBA rather than federal mandate.
   - `NON_PYRAMIDING`, `OFFSET_WEEKLY_OT` (modeled after FLSA §7(e)(6) / §7(h) creditable extra compensation at `>= 1.5x`), and `STACK` modes are explicitly configurable and produce itemized `PayLedger` and `AuditEntry` traces.
   - In `OFFSET_WEEKLY_OT` mode:
     - By default, qualifying worked-holiday premiums credit only against `OVERTIME_WEEKLY`.
     - Optional flags `creditAgainstDailyOvertime` and `creditAgainstSeventhDayOvertime` (both default `false`) allow qualifying worked-holiday premiums to credit against `OVERTIME_DAILY`/`DOUBLE_TIME_DAILY` and `OVERTIME_7TH_DAY`/`DOUBLE_TIME_7TH_DAY` in the same workweek.
     - In multi-rate workweeks, extra OT premiums are computed using the workweek's exact `Decimal` weighted-average regular rate.
     - The credit offset is always capped at the eligible overtime premium owed so total pay never drops below straight-time for actual hours worked.
   - Worked-holiday hours that are also overtime hours (e.g. a holiday worked after hour 40) keep the holiday premium, so pay does not depend on where in the week the holiday falls:
     - `STACK` (and non-creditable premiums or categories under `OFFSET_WEEKLY_OT`) pays both premiums (`HOLIDAY_WORKED_PREMIUM_STACKED_OT`, multiplier = holiday + OT − 1).
     - `OFFSET_WEEKLY_OT` with a creditable (`>= 1.5x`) premium pays the higher of the two (`HOLIDAY_WORKED_PREMIUM_ABSORBS_OT`); only the premium left over after covering those hours' own overtime is credited against other overtime.
   - A worked-holiday premium below 1.5x is not excludable under FLSA §7(e)(6)/(7), so it is included in the workweek's weighted-average regular rate.

6. **Pay Periods & Shared Workweeks**
   - Every `entries` item must start (local date) within `payPeriod`.
   - When a pay period begins mid-workweek, earlier hours from that workweek go in `priorPeriodEntries` (starting within 7 days before `payPeriod.startDate`). They count toward daily/weekly thresholds, consecutive-day streaks and the regular rate, but produce no pay lines.
   - In `ROLLING_24H` mode, a shift crossing the workweek start is split so each hour counts in the workweek in which it was worked.

7. **Minimum Wage Floor**
   - Every preset carries a dated `minimumWage` schedule (illustrative). The rate in effect on each worked hour's local date applies, so a shift crossing a rate change at a flat old rate is rejected; enter it as two entries with their own `rateMinor`.

     | Preset | 2026 | 2027 | Source (checked 2026-12-23) |
     | --- | --- | --- | --- |
     | `US-FLSA` | $7.25 | $7.25, no change | [US DOL](https://www.dol.gov/agencies/whd/minimum-wage/state) |
     | `US-CA` | $16.90 | $17.40 from 2027-01-01 | [CA DIR](https://www.dir.ca.gov/DIRNews/2026/2026-66.html) |
     | `US-NV` | $12.00 | $12.00, no change announced; the $18.00 daily overtime threshold (1.5x) is also unchanged | [NV Labor Commissioner, 2026-07-01 bulletin](https://labor.nv.gov/uploadedFiles/labornvgov/content/Employer/26.06.29%20Annual%20Bulletin%20-%20Daily%20Overtime.pdf) |
     | `US-AK` | $13.00, then $14.00 from 2026-07-01 | $15.00 from 2027-07-01; CPI-adjusted each January from 2028 | [AK DOLWD](https://labor.alaska.gov/lss/documents/Ballot_Measure_1_FAQ.pdf) |
     | `US-CO` | $15.16 | $15.71 from 2027-01-01 | [CDLE 2027 PAY CALC Order](https://cdle.colorado.gov/sites/g/files/lrnvjt4661/files/adopted_2027_pay_calc_order_7_ccr_1103-14_11.5.2026.pdf) |
     | `PR` | $10.50 | $10.50, no increase decreed | [Act 47-2021](https://bvirtualogp.pr.gov/ogp/Bvirtual/leyesreferencia/PDF/2-ingles/47-2021.pdf) |

   - If Nevada's minimum wage changes, update both `minimumWage` and `dailyWageThreshold.minWageHourlyMinor` in the preset.
   - Any worked hour paid below the floor (base rate or shift-specific rate) rejects the payrun with a `DomainValidationError` (`422` over HTTP). The check is per hour, not averaged across the workweek, which is the stricter state-law standard; FLSA alone allows workweek averaging.
   - `policyOverrides.minimumWage` replaces the preset schedule. `minimumWage: null` disables the check, local rates included.
   - **City and county minimum wages** (`localityCode`, sources checked 2026-12-24). 40 California and 4 Colorado localities are built in. The higher of the state and local rate applies to each worked hour ([CA DLSE](https://www.dir.ca.gov/dlse/faq_minimumwage.htm)), and it also feeds split-shift and reporting-time pay, pay by output, and tip credit. The UC Berkeley inventory lists no local minimum wage in Alaska, Nevada or Puerto Rico, and localities in other states have no preset.

     | Locality | Code | Before | Now | In effect from |
     | --- | --- | --- | --- | --- |
     | [Alameda](https://www.alamedaca.gov/Departments/Community-Development/Minimum-Wage) * | `US-CA-ALAMEDA` | $17.46 | $17.76 | July 1, 2026 |
     | [Belmont](https://www.belmont.gov/our-city/frequently-asked-questions/mmwage) * | `US-CA-BELMONT` | $18.95 | $19.60 | January 1, 2027 |
     | [Berkeley](https://berkeleyca.gov/doing-business/operating-berkeley/workforce-standards-and-enforcement) * | `US-CA-BERKELEY` | $19.18 | $19.61 | July 1, 2026 |
     | [Burlingame](https://burlingame.org/307/Minimum-Wage-Information) * | `US-CA-BURLINGAME` | $17.86 | $18.47 | January 1, 2027 |
     | [Cupertino](https://www.cupertino.org/our-city/city-news/cupertino-minimum-wage) * | `US-CA-CUPERTINO` | $18.70 | $19.25 | January 1, 2027 |
     | [Daly City](https://www.dalycity.org/388/Minimum-Wage) | `US-CA-DALY-CITY` | $17.50 | $18.10 | January 1, 2027 |
     | [East Palo Alto](https://www.ci.east-palo-alto.ca.us/econdev/page/local-minimum-wage) * | `US-CA-EAST-PALO-ALTO` | $17.90 | $18.50 | January 1, 2027 |
     | [El Cerrito](https://www.elcerrito.gov/940/Minimum-Wage-Ordinance) | `US-CA-EL-CERRITO` | $18.82 | $19.36 | January 1, 2027 |
     | [Emeryville](https://www.emeryville.org/Services/Business/Labor-Standards/Minimum-Wage-Ordinance) | `US-CA-EMERYVILLE` | $19.90 | $20.34 | July 1, 2026 |
     | [Foster City](https://www.fostercity.org/citymanager/page/city-foster-city-minimum-wage-ordinance) | `US-CA-FOSTER-CITY` | $17.85 | $18.36 | January 1, 2027 |
     | [Fremont](https://www.fremont.gov/business/minimum-wage) * | `US-CA-FREMONT` | $17.75 | $18.05 | July 1, 2026 |
     | [Half Moon Bay](https://www.halfmoonbay.gov/659/Minimum-Wage) | `US-CA-HALF-MOON-BAY` | $17.91 | $18.52 | January 1, 2027 |
     | [Hayward](https://www.hayward-ca.gov/local-minimum-wage), 1 to 25 employees | `US-CA-HAYWARD` | $16.90 | $17.40 | January 1, 2027 |
     | [Hayward](https://www.hayward-ca.gov/local-minimum-wage), 26 or more employees | `US-CA-HAYWARD` | $17.79 | $18.39 | January 1, 2027 |
     | [Los Altos](https://www.losaltosca.gov/511/Minimum-Wage) * | `US-CA-LOS-ALTOS` | $18.70 | $19.25 | January 1, 2027 |
     | [City of Los Angeles](https://wagesla.lacity.org/) * | `US-CA-LOS-ANGELES` | $17.87 | $18.42 | July 1, 2026 |
     | [Los Angeles County (unincorporated)](https://dcba.lacounty.gov/minimum-wage/) | `US-CA-LOS-ANGELES-COUNTY` | $17.81 | $18.47 | July 1, 2026 |
     | [Malibu](https://www.malibucity.org/793/Minimum-Wage) | `US-CA-MALIBU` | $17.27 | $17.91 | July 1, 2026 |
     | [Menlo Park](https://www.menlopark.gov/Government/Departments/City-Managers-Office/Economic-development/Local-minimum-wage-ordinance) | `US-CA-MENLO-PARK` | $17.55 | $18.05 | January 1, 2027 |
     | [Milpitas](https://www.milpitas.gov/688/Minimum-Wage) * | `US-CA-MILPITAS` | $18.20 | $18.50 | July 1, 2026 |
     | [Mountain View](https://econdev.mountainview.gov/resources/city-minimum-wage?locale=en) * | `US-CA-MOUNTAIN-VIEW` | $19.70 | $20.25 | January 1, 2027 |
     | [Novato](https://www.novato.gov/business/novato-minimum-wage), 1 to 25 employees * | `US-CA-NOVATO` | $16.90 | $17.40 | January 1, 2027 |
     | [Novato](https://www.novato.gov/business/novato-minimum-wage), 26 to 99 employees * | `US-CA-NOVATO` | $17.46 | $17.97 | January 1, 2027 |
     | [Novato](https://www.novato.gov/business/novato-minimum-wage), 100 or more employees * | `US-CA-NOVATO` | $17.73 | $18.25 | January 1, 2027 |
     | [Oakland](https://www.oaklandca.gov/Government/Departments/Workplace-Employment-Standards/Download-Minimum-Wage-and-Hotel-Wage-Posters) | `US-CA-OAKLAND` | $17.34 | $17.85 | January 1, 2027 |
     | [Palo Alto](https://www.paloalto.gov/Business/Minimum-Wage) | `US-CA-PALO-ALTO` | $18.70 | $19.25 | January 1, 2027 |
     | [Pasadena](https://www.cityofpasadena.net/planning/code-compliance/minimum-wage-ordinance/) * | `US-CA-PASADENA` | $18.04 | $18.57 | July 1, 2026 |
     | [Petaluma](https://cityofpetaluma.org/minimum-wage/) * | `US-CA-PETALUMA` | $18.31 | $18.93 | January 1, 2027 |
     | [Redwood City](https://www.redwoodcity.org/departments/city-manager/city-manager-s-initiatives/local-minimum-wage) * | `US-CA-REDWOOD-CITY` | $18.65 | $19.30 | January 1, 2027 |
     | [Richmond](https://www.ci.richmond.ca.us/2615/Minimum-Wage-Ordinance) | `US-CA-RICHMOND` | $19.18 | $19.61 | January 1, 2027 |
     | [San Carlos](https://www.cityofsancarlos.org/business/minimum_wage.php) * | `US-CA-SAN-CARLOS` | $17.75 | $18.35 | January 1, 2027 |
     | [City of San Diego](https://www.sandiego.gov/compliance/minimum-wage) * | `US-CA-SAN-DIEGO` | $17.75 | $18.35 | January 1, 2027 |
     | [San Francisco](https://sf.gov/information/understanding-minimum-wage-ordinance) | `US-CA-SAN-FRANCISCO` | $19.18 | $19.61 | July 1, 2026 |
     | [San Jose](https://www.sanjoseca.gov/your-government/departments-offices/public-works/labor-compliance/minimum-wage-ordinance) * | `US-CA-SAN-JOSE` | $18.45 | $19.00 | January 1, 2027 |
     | [City of San Mateo](https://www.cityofsanmateo.org/3278/Minimum-Wage) | `US-CA-SAN-MATEO` | $18.60 | $19.25 | January 1, 2027 |
     | [San Mateo County (unincorporated)](https://www.smcgov.org/ceo/minimum-wage-increase-unincorporated-areas) * | `US-CA-SAN-MATEO-COUNTY` | $17.95 | $18.58 | January 1, 2027 |
     | [City of Santa Clara](https://www.santaclaraca.gov/our-city/government/governance/city-initiatives/minimum-wage-ordinance) * | `US-CA-SANTA-CLARA` | $18.70 | $19.25 | January 1, 2027 |
     | [Santa Monica](https://www.santamonica.gov/minimum-wage) * | `US-CA-SANTA-MONICA` | $17.81 | $18.47 | July 1, 2026 |
     | [Santa Rosa](https://www.srcity.org/3164/Minimum-Wage) | `US-CA-SANTA-ROSA` | $18.21 | $18.83 | January 1, 2027 |
     | [City of Sonoma](https://www.sonomacity.org/wages/), 1 to 25 employees * | `US-CA-SONOMA` | $17.38 | $17.97 | January 1, 2027 |
     | [City of Sonoma](https://www.sonomacity.org/wages/), 26 or more employees * | `US-CA-SONOMA` | $18.47 | $19.10 | January 1, 2027 |
     | [South San Francisco](https://www.ssfca.gov/Departments/City-Manager/Local-Minimum-Wage) * | `US-CA-SOUTH-SAN-FRANCISCO` | $18.15 | $18.75 | January 1, 2027 |
     | [Sunnyvale](https://www.sunnyvale.ca.gov/business-and-development/your-business-center/minimum-wage) * | `US-CA-SUNNYVALE` | $19.50 | $20.05 | January 1, 2027 |
     | [West Hollywood](https://www.weho.org/business/operate-your-business/minimum-wage) * | `US-CA-WEST-HOLLYWOOD` | $20.25 | $20.94 | January 1, 2027 |
     | [City of Boulder](https://bouldercolorado.gov/local-minimum-wage) | `US-CO-BOULDER` | $16.82 | $18.17 | January 1, 2027 |
     | [Boulder County (unincorporated)](https://bouldercounty.gov/departments/commissioners/local-minimum-wage/) | `US-CO-BOULDER-COUNTY` | $16.82 | $17.43 | January 1, 2027 |
     | [Denver](https://denvergov.org/Government/Agencies-Departments-Offices/Agencies-Departments-Offices-Directory/Auditors-Office/Denver-Labor/Citywide-Minimum-Wage/Minimum-Wage) * | `US-CO-DENVER` | $19.29 | $19.84 | January 1, 2027 |
     | [Edgewater](https://www.edgewaterco.gov/doing-business/minimum-wage) * | `US-CO-EDGEWATER` | $18.17 | $19.84 | January 1, 2027 |

     Unmarked rows had their newest rate read on the locality's own page. Rows marked * come from the [UC Berkeley Labor Center inventory](https://laborcenter.berkeley.edu/inventory-of-us-city-and-county-minimum-wage-ordinances/), cross-checked against [CalChamber](https://hrcalifornia.calchamber.com/articles/new-year-new-2027-minimum-wage-rates) (January rates), [its July 2026 list](https://hrcalifornia.calchamber.com/articles/california-local-minimum-wage-increases-for-july-1-2026) or, for Colorado, [EPI](https://www.epi.org/chart/2027-new-year-mw-table-2-minimum-wage-increases-tipped-minimum-wage-increases-and-type-of-increase-by-locality/). Rates before July 2026 for July cities are from [AALRR](https://www.aalrr.com/Labor-Employment-Law-Blog/numerous-local-minimum-wages-poised-to-increase-effective-july-1-2025).
     - **Which hours count:** only those worked inside the locality. Most ordinances also need a minimum time there each week (2 hours in many California cities, 4 in Denver and Boulder County). The engine does not check this: leave the code off when it is not met. The "unincorporated" county rates do not apply inside cities, even where the mailing address names one.
     - **Employer size** decides the rate in Hayward, Novato and Sonoma. Hayward and Sonoma count all employees, inside and outside the city; Novato's page does not say. `employerSize` is required there.
     - **Edgewater:** $19.84 is Denver's 2027 rate, which caps Edgewater's own $19.99 step (Ordinance 2026-11, as reported by [Recording Law](https://www.recordinglaw.com/us-laws/minimum-wage/colorado-minimum-wage/)). Its tip credit is $4.67 in 2026 and $6.15 in 2027 ([EPI](https://www.epi.org/chart/2027-new-year-mw-table-2-minimum-wage-increases-tipped-minimum-wage-increases-and-type-of-increase-by-locality/); Ordinance 2026-19, as reported by [StateWageCalc](https://statewagecalc.com/guides/colorado/tipped-minimum-wage-tip-credit-rules/)). The city page read did not show the final 2027 figures, so confirm them with the city. The other three use the state's $3.02. Local tip credits cover food and beverage workers only, which is not checked.
     - **Dates outside the loaded rates** still calculate, with the last known rate or the state rate, and add an `..._UNCONFIRMED` audit entry. July localities need new rates by 2027-07-01 and the rest by 2028-01-01. A test fails 30 days before any rate runs out, and a scheduled check looks for new ones; see [docs/wage-rate-check.md](./docs/wage-rate-check.md).
     - Using the local rate for split-shift and reporting-time pay is an engineering reading; confirm it with counsel.
     - **Not modeled:** hotel, airport, amusement park and event center minimums (e.g. Los Angeles, Long Beach, Glendale, Oakland, San Diego, Santa Monica, West Hollywood), state fast food, health care and agricultural minimums, San Francisco's lower government-supported employee rate, Richmond's medical benefit credit, and youth or learner rates. Use `policyOverrides.minimumWage` without a `localityCode` for these.

8. **Input Safeguards**
   - Intervals of any kind (`WORKED`, `PTO`, `UNWORKED_HOLIDAY`) may not overlap, so the same minutes are never paid twice. Back-to-back intervals are allowed.
   - A single interval longer than `maxIntervalMinutes` (default 1440 = 24h) is rejected as a likely missed clock-out.

9. **Timestamp & Timezone Precision**
   - `WorkInterval.create` requires explicit ISO-8601 UTC (`Z`/`z`) or numeric offset (`±HH:MM` / `±HHMM`) designators on `startUtc` and `endUtc`, rejecting ambiguous offset-less local wall-clock strings with a `DomainValidationError` (`422` over HTTP).

8. **Salaried Employees** (`salary`, sources checked 2026-12-24)
   - **Minimum salary for exempt employees.** A salary below the minimum rejects the pay run. It is compared for a full pay period, before proration and deductions. Where a new minimum starts within a pay period, each scheduled workday counts at its own amount.

     | Preset | 2026, per week | 2027, per week | No minimum for | Source |
     | --- | --- | --- | --- | --- |
     | `US-FLSA` | $684 | $684, no change; the 2024 increase was vacated | Doctors, lawyers, teachers, outside sales | [US DOL](https://www.dol.gov/agencies/whd/overtime/salary-levels), [final rule of 2026-05-15](https://www.federalregister.gov/documents/2026/05/15/2026-09839/defining-and-delimiting-the-exemptions-for-executive-administrative-professional-outside-sales-and) |
     | `US-CA` | $1,352 ($70,304 a year) | $1,392 ($72,384 a year) | Outside sales | Twice the state minimum wage for 40 hours ([DLSE](https://dir.ca.gov/dlse/FAQ_overtime.htm)); local rates do not count |
     | `US-CA`, computer professionals | $122,573.13 a year | $127,108.34 a year | | [CA DIR](https://www.dir.ca.gov/oprl/ComputerSoftware.htm) |
     | `US-NV` | $684 | $684 | As federal | NAC 608.125(3) uses the federal definitions |
     | `US-AK` | $1,040, then $1,120 from 2026-07-01 | $1,200 from 2027-07-01 | Outside sales | Twice the minimum wage for 40 hours, AS 23.10.055(b) ([AK DOLWD](https://dol.alaska.gov/lss/ballot-1-faq-2025.html)) |
     | `US-CO` | $1,111.23 | $1,151.23 * | Doctors, lawyers, teachers, outside sales | [CDLE 2026 order](https://cdle.colorado.gov/sites/cdle/files/adopted_2026_pay_calc_order_7_ccr_1103-14_12.8.25.docx), [Rule 2.5](https://www.law.cornell.edu/regulations/colorado/7-CCR-1103-1-2) |
     | `PR` | $455 | $455 | Doctors, lawyers, teachers, outside sales | [US DOL](https://www.dol.gov/agencies/whd/overtime/salary-levels), [Regulation 13](https://trabajo.pr.gov/docs/Normas_del_Trabajo/Reglamentos/Reglamento_Num_13_5ta_Rev_2005_Define_los_Terminos_Administrador_Ejecutivo_y_Profesional.pdf) |

     \* The official 2027 order could not be opened. Two independent sources give the amount: [ADP](https://sbshrs.adpinfo.com/blog/minimum-salary-requirements-for-overtime-exemption-in-2027) and [Epstein Becker Green](https://www.ebglaw.com/workforce-bulletin/state-minimum-wage-and-exemption-thresholds-to-increase-on-january-1-2027).

     Colorado amounts before 2026 and the California computer amount before 2026 are not loaded; the audit trail says so (`..._UNCONFIRMED`), and no minimum is checked for those dates.
   - **Colorado** also requires an exempt salary to cover minimum wage for all hours worked, local rates included. That is checked per workweek against the entries given, so give the hours.
   - **The duties test is not checked.** The caller states the exemption, and every statement records that in an audit entry (`FLSA_541_EXEMPT_STATUS`).
   - **Deductions from an exempt salary** ([29 CFR 541.602](https://www.law.cornell.edu/cfr/text/29/541.602)) are accepted for full days of personal absence, sickness (under a bona fide sick-pay plan, not checked) or disciplinary suspension (under a written policy, not checked), for whole workweeks without work, and for any part of a day of family and medical leave. Others are rejected. In California a suspension may not be deducted ([CalChamber](https://p-hrcalifornia.calchamber.com/hr-library/recruiting-hiring/exempt-nonexempt/deductions-from-an-exempt-employees-salary), citing DLSE), nor part of a day ([DLSE letter 2009-11-23](https://www.dir.ca.gov/dlse/opinions/2009-11-23.pdf)). Exemptions with no minimum salary have no such limits. A whole workweek without work is judged by the entries and pay period given, so for a week that continues into the next period, make sure no work follows.
   - **Salaried employees who earn overtime.** The regular rate is the weekly salary / the hours it is agreed to cover, rounded up to the cent ([29 CFR 778.113](https://www.law.cornell.edu/cfr/text/29/778.113)). A semi-monthly salary is x 24 / 52, a monthly one x 12 / 52. Overtime is paid at the full multiplier on top of the salary, and non-overtime hours beyond the agreed ones at straight time. The salary can cover at most 40 hours a week; [California](https://dir.ca.gov/dlse/FAQ_overtime.htm) (Labor Code 515(d)), [Colorado](https://www.law.cornell.edu/regulations/colorado/7-CCR-1103-1-1) (Rule 1.8.2) and Alaska (8 AAC 15.100) figure it the same way unless fewer hours were agreed. Nevada (NAC 608.125(2)) and [Puerto Rico](https://bvirtualogp.pr.gov/ogp/Bvirtual/leyesreferencia/PDF/2-ingles/379-1948.pdf) (Act 379) divide by hours worked when no rate is agreed; in overtime weeks the engine's method pays at least as much.
     - Time off is taken from the agreed hours only when unpaid. Paid leave and holidays do not raise pay when the hours are worked on another day of the week.
     - A percentage bonus is figured on the week's salary, or on the value of its hours if that is higher.
   - **Proration and deductions.** Someone employed for part of a period is paid, per scheduled workday, the higher of its share of the pay period and of the week, up to the full salary. An unpaid day deducts the lower of the two.
   - **Points to confirm with counsel:** whether Alaska excuses doctors, lawyers and teachers from the minimum salary (treated as not excused); the choice of daily share when prorating.
   - Not modeled: the fluctuating workweek (29 CFR 778.114), exempt computer professionals and California physicians paid by the hour, the highly compensated employee test, counting bonuses toward the minimum salary (29 CFR 541.602(a)(3)), fee-basis pay, offsets for jury, witness or military pay, penalties for major safety violations, the separate California rules for private-school teachers and fast-food managers, and a salary that changes within a pay period (split the change at a pay period).
