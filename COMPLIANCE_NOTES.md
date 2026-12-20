# Compliance Notes & Legal Disclaimer

> **IMPORTANT DISCLAIMER:** The jurisdiction presets, policy evaluators, and calculation rules in this repository (`US-FLSA`, `US-CA`, `US-NV`, `US-AK`, `US-CO`, `PR`, holiday credit rules, and override hooks) are **configurable engineering models** intended for software architecture, domain-driven design, and automated testing. **They do not constitute legal, tax, accounting, or payroll compliance advice.**
>
> Wage-and-hour laws change frequently and depend on employer size, industry, collective bargaining agreements (CBAs), employee exempt/non-exempt classification, local ordinances, and administrative guidance. Before using any payroll calculation logic in production, consult qualified employment counsel and a certified payroll professional.

## Modeling Scope & Key Assumptions

1. **US Federal FLSA (`US-FLSA`)**
   - Models the baseline 40-hour workweek 1.5x overtime threshold for non-exempt hourly employees.
   - Excludes unworked holiday and PTO hours from overtime hour accumulation by default (`unworkedHolidayCountsTowardOvertime: false`, `ptoCountsTowardOvertime: false`).
   - Does **not** automatically compute weighted-average regular rates for multiple pay rates, nondiscretionary bonuses, piece-rate work, tip credits, or fluctuating workweek arrangements unless extended.
   - Supports configurable `StateLocalOverrideHooks` and `EmployerCoverageOverride` for layering state, municipal, or CBA rules on top of the federal baseline.

2. **California (`US-CA`)**
   - Models daily 1.5x (>8h), daily 2.0x (>12h), weekly 1.5x (>40h straight-time without pyramiding), and 7th consecutive workday in a workweek (1.5x up to 8h, 2.0x above 8h), including an illustrative small-schedule exemption (`<= 30h/week` and `<= 6h/day`, modeled after Labor Code §556).
   - Supports `AlternativeWorkweekConfig` (e.g., `CA_4X10_ALTERNATIVE_WORKWEEK`) for approved 4/10 schedules (10h straight-time, >10h 1.5x, >12h 2.0x). Actual California alternative workweek schedules require formal secret-ballot employee elections and DLSE filing under applicable IWC Wage Orders.
   - Does not model meal/rest break premiums, split-shift premiums, reporting-time pay, or industry-specific Wage Order exceptions.

3. **Nevada (`US-NV`)**
   - Models the statutory wage-threshold eligibility gate (`regularRate < 1.5 * minWage`) using an illustrative `$12.00/hr` minimum wage (`$18.00/hr` threshold). Employers must keep `minWageHourlyMinor` synchronized with current Nevada statutory rates and applicable health-benefit rules.
   - Supports both `ROLLING_24H` shift-anchored workday windows (default) and a `CALENDAR_WORKDAY` midnight-reset toggle (`withMidnightResetToggle`).
   - Supports `NV_4X10_ALTERNATIVE_WORKWEEK` for mutual 4/10 schedule agreements (modeled after NRS 608.018(2)(b)).

4. **Alaska (`US-AK`), Colorado (`US-CO`), and Puerto Rico (`PR`)**
   - `US-AK`: Models 8h/day 1.5x and 40h/week 1.5x, with optional `EmployerCoverageOverride` for small-employer thresholds (e.g., `< 4` employees).
   - `US-CO`: Models COMPS Order 12h/day 1.5x and 40h/week 1.5x. (Consecutive-hour shifts spanning midnight and rest/meal period rules may require additional configuration.)
   - `PR`: Models 8h/day 1.5x, 40h/week 1.5x, and 7th consecutive rest-day 1.5x (legacy pre-2017 hire 2.0x tiers can be configured via `applyJurisdictionOverrides`).

5. **Holiday & Premium Pay Credit Rules**
   - Holiday pay is generally a matter of employer policy or CBA rather than federal mandate.
   - `NON_PYRAMIDING`, `OFFSET_WEEKLY_OT` (modeled after FLSA §7(e)(6) / §7(h) creditable extra compensation at `>= 1.5x`), and `STACK` modes are explicitly configurable and produce itemized `PayLedger` and `AuditEntry` traces.
   - In `OFFSET_WEEKLY_OT` mode, the credit offset is capped at the weekly overtime premium owed so extra holiday compensation is never clawed back below zero overtime premium.
