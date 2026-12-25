import outbound from "../../lib/outbound.json";

// The text comes from outbound.json. scripts/privacy/outbound-scan.test.mjs
// looks for the patterns it knows and fails at a place that file does not list.
export function PrivacyBox() {
  return (
    <section
      aria-labelledby="privacy-box-title"
      className="bg-surface-alt border-border rounded-lg border p-4"
    >
      <h3 id="privacy-box-title" className="text-sm font-semibold">
        What leaves this computer
      </h3>
      {outbound.destinations.map((destination) => (
        <dl
          key={destination.host}
          className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm"
        >
          <dt className="text-text-muted">What</dt>
          <dd>{destination.sends}</dd>
          <dt className="text-text-muted">To</dt>
          <dd>
            {destination.name} ({destination.host})
          </dd>
          <dt className="text-text-muted">When</dt>
          <dd>{destination.when}</dd>
        </dl>
      ))}
      <p className="text-text-muted mt-3 text-sm">{outbound.note}</p>
    </section>
  );
}
