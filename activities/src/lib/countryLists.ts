import countries from "world-countries"
import { capitalOf } from "./capitalOverrides"

// Matches Jobs/dailyHubChallengesJob.ts on the bot side - dependent territories (French Guiana,
// Puerto Rico, etc.) are never a valid answer, so they shouldn't be offered as suggestions either.
// A few are kept in despite being tagged `independent: false` there - see that file for why.
const KEEP_DESPITE_DEPENDENT = new Set(["Hong Kong", "Taiwan", "Palestine", "Western Sahara"])
// Countries `world-countries` doesn't have at all - same list as EXTRA_COUNTRIES in the bot's Jobs/dailyHubChallengesJob.ts, kept in sync by hand.
// latlng is the rough middle of the country, as world-countries gives it - geo.ts uses it for how far off a wrong guess was.
export const EXTRA_COUNTRIES: { name: { common: string }; capital: string[]; latlng: number[] }[] = [
  { name: { common: "Somaliland" }, capital: ["Hargeisa"], latlng: [9.5, 46] },
]
const sovereign = [...countries.filter((c) => c.independent !== false || KEEP_DESPITE_DEPENDENT.has(c.name.common)), ...EXTRA_COUNTRIES]

// Suggestion sources for the free-text typeahead - not the source of truth for a correct answer
// (the server holds that), just what the UI offers to autocomplete against.
export const countryNames = sovereign.map((c) => c.name.common).sort()
export const capitalNames = sovereign.flatMap((c) => capitalOf(c) ?? []).sort()
