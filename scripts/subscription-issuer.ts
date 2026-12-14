import {
  distinctVehicleEvidence,
  type LegalDocumentCitation,
} from "../packages/domain/src/provider-legal-documents";

// Use a complete name in a subscription role on a single page. Neither a
// nearby LLC nor an isolated class label identifies the issuing vehicle.
const title =
  /^(?:amended and restated )?(?:subscription|operating|limited liability company) agreement\b/iu;
const acceptance =
  /^(?:subscription (?:acceptance|accepted(?: by)?)|acceptance (?:of (?:the )?subscription|by (?:the )?(?:company|issuer|fund))|(?:agreed and )?accepted(?: and (?:agreed(?: to)?|acknowledged))?(?: by)?|countersigned by|company acceptance)\b/iu;
const execution =
  /^(?:(?:company|issuer|fund) )?(?:execution|signature|acceptance) page\b/iu;
const otherRole =
  /\b(?:manager|managing member|administrator|beneficiary|payee|subscriber|investor|portfolio (?:company|investment)|underlying (?:company|investment)|target company|general partner|payment instructions|wire instructions|parent|custodian|agent|bank)\b/iu;
const classLine =
  /^Class [A-Z0-9-]{1,24}(?: (?:membership |limited liability company )?(?:units?|interests?))?\.?$/iu;
const classSuffix =
  /(?:, | [-–—] | \(| )(Class [A-Z0-9-]{1,24})(?: (?:membership |limited liability company )?(?:units?|interests?))?\)?\.?$/iu;
const classPrefix =
  /^(Class [A-Z0-9-]{1,24}) (?:membership |limited liability company )?(?:interests?|units?) (?:in|of) /iu;
const definition =
  /^(.+?\bL\.?L\.?C\.?(?:, Class [A-Z0-9-]{1,24})?)(?:, a [A-Za-z ]{2,40} limited liability company)? \((?:the )?["“](?:company|fund|issuer)["”]\)[.,]?$/iu;

const capacity = (following: string) =>
  /^,? *(?:(?:solely )?as|in (?:its|the) capacity as|its)\b/iu.test(
    following,
  ) && otherRole.test(following);

function issuer(
  value: string,
  quote: string,
  page: number,
): LegalDocumentCitation | null {
  if (quote.length > 2_000 || otherRole.test(value)) return null;
  value = definition.exec(value)?.[1] ?? value;
  const suffix = classSuffix.exec(value);
  const prefix = classPrefix.exec(value);
  const interestClass = suffix?.[1] ?? prefix?.[1];
  const legalName = value.slice(prefix?.[0].length ?? 0, suffix?.index);
  if (
    (prefix && suffix) ||
    legalName.length > 1_000 ||
    !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} &,'’./()-]*[ ,]L\.?L\.?C\.?$/iu.test(
      legalName,
    ) ||
    /\b(?:or|as|from|by|through|for|of|to|with|the undersigned|agreement|class|company name|on behalf|accepts?|signed|dated|interests?|units?)\b/iu.test(
      legalName,
    ) ||
    (legalName.match(/\bL\.?L\.?C\b/giu)?.length ?? 0) !== 1
  )
    return null;
  return {
    legalName,
    role: "subscription_issuer",
    page,
    quote,
    ...(interestClass ? { interestClass } : {}),
  };
}

export function vehicleCitations(
  pages: readonly string[],
  definitions: readonly LegalDocumentCitation[],
  titles: readonly LegalDocumentCitation[],
  companyNames: readonly string[],
  partial = false,
) {
  const candidates: LegalDocumentCitation[] = [];
  const excluded = new Set(companyNames.map((name) => name.toLowerCase()));
  const definedNames = new Set(definitions.map((item) => item.legalName));
  // An attached parent agreement is not the invested series. Explicit
  // subscription/acceptance claims still need to agree with the definition.
  const definesParent = pages.some((page) =>
    /["“]?(?:Parent|Master)\s+(?:LLC|LP|Agreement)["”]?\s*:/iu.test(page),
  );
  const subscription = pages.some((page) =>
    /\bsubscription\s+agreement\b/iu.test(page),
  );
  for (const [index, page] of pages.entries()) {
    const lines = page
      .split(/\r?\n/u)
      .map((line) => line.replace(/\s+/gu, " ").trim())
      .filter(Boolean);
    for (const [i, line] of lines.entries()) {
      if (line.length > 2_000) continue;
      const next = lines[i + 1] ?? "";
      const previous = lines[i - 1] ?? "";
      // Do not offer an attached operating agreement for a separately
      // identified portfolio company or an agent signing for the issuer.
      const label = /^["“]?([^:]{1,60}?)["”]?: *(.*)$/u.exec(line);
      if (capacity(next)) {
        excluded.add(
          (label?.[2] || line).replace(classSuffix, "").toLowerCase(),
        );
      }
      if (
        (label && otherRole.test(label[1]!)) ||
        otherRole.exec(line)?.[0] === line
      ) {
        const party = label?.[2] || next;
        excluded.add(party.replace(classSuffix, "").toLowerCase());
        continue;
      }
      const heading = title.exec(line);
      const governingTitle = heading && !/subscription/iu.test(heading[0]);
      const propose = (value: string, start = i, end = i) => {
        const following = lines[end + 1] ?? "";
        if (classLine.test(following)) {
          value += " " + following;
          end++;
        }
        const result = issuer(
          value,
          lines.slice(start, end + 1).join(" "),
          index + 1,
        );
        if (!result) return;
        // An attached operating agreement can supply a class for the
        // defined issuer. It cannot substitute a different vehicle.
        if (
          governingTitle &&
          definedNames.size > 0 &&
          (!result.interestClass || !definedNames.has(result.legalName))
        )
          return;
        if (capacity(lines[end + 1] ?? ""))
          excluded.add(result.legalName.toLowerCase());
        else candidates.push(result);
      };
      if (
        label &&
        /^(?:legal )?(?:issuer|fund|series)(?: (?:legal )?name)?$/iu.test(
          label[1]!,
        )
      ) {
        const value = label[2]!;
        if (
          !value ||
          classSuffix.test(value) ||
          classPrefix.test(value) ||
          classLine.test(next)
        )
          propose(value || next, i, value ? i : i + 1);
      }

      if (heading && !definesParent) {
        const rest = line.slice(heading[0].length).replace(/^ *[:–—-]? */u, "");
        let end = rest ? i : i + 1;
        let value = rest || next;
        if (/^(?:of|for|in)$/iu.test(value)) value = lines[++end] ?? "";
        value = value.replace(/^(?:of|for|in) /iu, "");
        if (classPrefix.exec(value + " ")?.[0] === value + " ")
          value += " " + (lines[++end] ?? "");
        propose(value, i, end);
        if (!rest && previous) {
          const start = classLine.test(previous) && i >= 2 ? i - 2 : i - 1;
          propose(lines.slice(start, i).join(" "), start);
        }
      }
      const cover = /^(.+?)(?: +[-–—])? +subscription agreement$/iu.exec(line);
      if (cover && !definesParent) propose(cover[1]!);
      const accepted = acceptance.exec(line);
      if (accepted) {
        const rest = line
          .slice(accepted[0].length)
          .replace(
            /^(?: (?:the )?(?:company|fund|issuer)(?= *:|$))? *:? */iu,
            "",
          );
        const party = (rest || next).replace(
          /^(?:company|fund|issuer): */iu,
          "",
        );
        propose(party, i, rest ? i : i + 1);
      }
      if (
        /^(?:company|issuing company|issuing entity|investment vehicle)(?::|$)/iu.test(
          line,
        )
      ) {
        const value = label?.[2];
        const end = value ? i : i + 1;
        const context =
          execution.test(previous) ||
          acceptance.test(previous) ||
          title.test(previous);
        const signed = /^by:/iu.test(lines[end + 1] ?? "");
        if (context || (subscription && (signed || !/^company\b/iu.test(line))))
          propose(value || next, context ? i - 1 : i, end);
      }
      // A generic signature page may instead name the subscriber.
      if (
        execution.test(line) &&
        /^(?:company|issuer|fund) /iu.test(line) &&
        /^by:/iu.test(lines[i + 2] ?? "")
      ) {
        propose(next, i, i + 1);
      }
      const clause =
        /^(?:the )?(?:undersigned|subscriber)(?: hereby)? subscribes for (.+)$/iu.exec(
          line,
        );
      if (clause && classPrefix.test(clause[1]!)) {
        propose(clause[1]!.replace(/(LLC)\.$/iu, "$1"));
      } else if (subscription && definition.test(line)) {
        propose(line);
      }
    }
  }
  const explicit =
    definitions.length > 0 || definesParent ? definitions : titles;
  // A standalone LLC definition on an incomplete agreement is only an
  // issuer proposal. Apply the same name and role exclusions as a heading.
  const primary = partial
    ? explicit.map(
        (item) => issuer(item.legalName, item.quote, item.page) ?? item,
      )
    : explicit;
  // A governing-agreement title already recognized above retains its role.
  // A separate clause or a longer class-bearing excerpt is distinct.
  const recognized = new Set(primary.map((item) => item.quote));
  return distinctVehicleEvidence(
    [...primary, ...candidates.filter((item) => !recognized.has(item.quote))]
      .filter((item) => !excluded.has(item.legalName.toLowerCase()))
      .map((citation) => ({ citation })),
  ).map(({ citation }) => citation);
}
