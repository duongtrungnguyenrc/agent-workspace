import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const fixture = JSON.parse(readFileSync(new URL("./seed.json", import.meta.url), "utf8"));
const profile = process.argv[2];
if (!Object.hasOwn(fixture.profiles, profile)) {
  console.error(`Usage: node benchmark/expand-seed.mjs <${Object.keys(fixture.profiles).join("|")}>`);
  process.exit(1);
}

const tickets = [...fixture.tickets_in_order];
const dense = fixture.dense_expansion;
if (profile !== "clean") {
  for (const domain of dense.domains) {
    const group = `noise.${domain.toLowerCase()}`;
    tickets.push({ key: group, type: "group", title: `${domain} editorial program` });
    for (const feature of dense.features) {
      const parent = `${group}.${feature.toLowerCase()}`;
      const title = `${domain} ${feature} ${dense.phrase}`;
      tickets.push({ key: parent, parent: group, type: "feature", title });
      for (const { type, suffix, specification } of dense.feature_children) {
        tickets.push({ key: `${parent}.${suffix}`, parent, type, title: `${title}: ${suffix}`, specification });
      }
    }
  }
  for (const topic of dense.same_feature_backlog) {
    tickets.push({
      key: `margin.backlog.${topic.replaceAll(" ", "-")}`,
      parent: "margin.home",
      type: "requirement",
      title: `Margin ${dense.phrase}: ${topic}`,
      specification: `Record ${topic} for a later release; not part of the public article index.`,
    });
  }
  tickets.push(dense.alternate);
}

assert.equal(tickets.length, fixture.profiles[profile]);
const keys = new Set();
const revisions = new Set();
const links = [];
const actions = tickets.map(({ key, parent, type, title, specification = title }) => {
  assert(!keys.has(key), `Duplicate ticket key: ${key}`);
  assert(!parent || keys.has(parent), `Unknown or out-of-order parent: ${parent}`);
  keys.add(key);
  const revision = key === "margin.layout" ? "layout-v1" : key === "margin.carousel" ? "carousel-v1" : `${key}-v1`;
  revisions.add(revision);
  return {
    tool: "ticket_create",
    key,
    revision,
    input: {
      type,
      title,
      ...(parent && { parent_id: { ticket: parent } }),
      raw_requirement: specification,
      source_type: "synthetic",
      source_snapshot: specification,
    },
  };
});

for (const { label, specification, reason, supersedes } of fixture.layout_revisions_in_order) {
  assert(!revisions.has(label), `Duplicate revision: ${label}`);
  assert(revisions.has(supersedes), `Unknown preceding revision: ${supersedes}`);
  revisions.add(label);
  actions.push({
    tool: "ticket_update",
    revision: label,
    input: {
      id: { ticket: "margin.layout" },
      raw_requirement: specification,
      revision_reason: reason,
    },
  });
  links.push([label, "supersedes", supersedes]);
}

for (const link of fixture.variants[profile] ?? []) links.push(link.split(" "));
for (const [from, link_type, to] of links) {
  assert(revisions.has(from) && revisions.has(to), `Unresolved link endpoint: ${from} -> ${to}`);
  assert(["supersedes", "contradicts"].includes(link_type), `Unknown link type: ${link_type}`);
  actions.push({
    tool: "ticket_link_revision",
    input: {
      id: { owner_of_revision: from },
      from_revision_id: { revision: from },
      to_revision_id: { revision: to },
      link_type,
    },
  });
}

process.stdout.write(`${JSON.stringify({ fixture: fixture.fixture, profile, actions }, null, 2)}\n`);
