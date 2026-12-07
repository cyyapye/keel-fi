// Additional routes in the queued local catalogue only.
export const queued = {
  "maintenance-manual": {
    first: 'h2:text-is("Holdings")',
    last: 'button:text-is("Add holding")',
  },
  "maintenance-links": { first: ".position-links-heading" },
  "maintenance-investment": {
    first: ".distribution-identity",
    last: ".distribution-amount",
  },
  "maintenance-terms": {
    first: ':text-is("Management fee · prepaid")',
    last: ':text-is("2 years prepaid")',
  },
  "legal-name": {
    first: ".legal-entity-candidate h3",
    last: 'p:has-text("Sydecar agreement")',
  },
  "issuer-grouping": {
    first: 'h2:has-text("Cedar Robotics")',
    last: 'a:text-is("Group with company")',
  },
  "agreement-company": {
    first: 'h3:text-is("Underlying company")',
    last: ".investment-review__company-basis p",
  },
  "counsel-export": {
    first: 'h1:text-is("Legal entities")',
    last: ".legal-entities__header button",
  },
  "provider-reconnect": {
    first: ".provider-agent-row__heading h3",
    last: ".provider-agent-row__status",
  },
  "brokerage-recovery": {
    first: 'p:has-text("1 position updated automatically")',
  },
  "financing-proposal": {
    first: 'p.eyebrow:has-text("Review 1")',
    last: 'h2:has-text("Series C")',
  },
};
