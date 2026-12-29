const RELEASE_HEADING_RE = /^## \[([^\]]+)\](?: - (\d{4}-\d{2}-\d{2}))?\s*$/;
const SECTION_HEADING_RE = /^###\s+(.+?)\s*$/;
const BULLET_RE = /^(\s*)-\s+(.*)$/;

function sectionItems(release, title = "Changes") {
  const last = release.sections.at(-1);
  if (last?.title === title) return last.items;
  const items = [];
  release.sections.push({ title, items });
  return items;
}

export function parseChangelog(markdown) {
  const releases = [];
  let currentRelease = null;
  let items = null;

  for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    const releaseHeading = line.match(RELEASE_HEADING_RE);
    if (releaseHeading) {
      const version = releaseHeading[1].trim().replace(/^v/i, "");
      currentRelease = { version, tag: `v${version}`, date: releaseHeading[2] ?? null, sections: [] };
      releases.push(currentRelease);
      items = null;
      continue;
    }

    if (!currentRelease) continue;

    const sectionHeading = line.match(SECTION_HEADING_RE);
    if (sectionHeading) {
      items = sectionItems(currentRelease, sectionHeading[1].trim());
      continue;
    }

    const text = line.trim();
    if (!text) continue;
    items ??= sectionItems(currentRelease);
    const last = items.at(-1);
    const bullet = line.match(BULLET_RE);
    if (!bullet && last) {
      last.text += ` ${text}`;
      continue;
    }
    const item = { text: bullet ? bullet[2].trim() : text, children: [] };
    if (bullet && last && bullet[1].replace(/\t/g, "  ").length >= 2) last.children.push(item);
    else items.push(item);
  }

  return { releases };
}
