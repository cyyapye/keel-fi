import { TextLink } from "@keel/ui";
import { productDestination, type JourneyScope } from "./journey-scope";

declare const CATALOGUE_RETURN_URL: string;

export function ScopeReference({ scope }: { scope: JourneyScope }) {
  const target = scope.destination && productDestination(scope.destination);
  return (
    <p className="catalogue-scope">
      <strong>{scope.screen}</strong>
      <span>
        {scope.kind} · {scope.subject}
      </span>
      {target && (
        <TextLink
          href={
            new URL(target.path, new URL(CATALOGUE_RETURN_URL, location.href))
              .href
          }
        >
          Open {target.label} in Keel
        </TextLink>
      )}
    </p>
  );
}
