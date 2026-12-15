import { ownEntry } from '@bifrost/shared';
import type { ReactNode } from 'react';
import { createElement } from 'react';

export interface ChangelogItem {
  title: string;
  description: string;
  isBold: boolean;
}

export interface ChangelogSection {
  name: string;
  items: ChangelogItem[];
}

export interface ChangelogVersion {
  version: string;
  /** Release date (YYYY-MM-DD) from the heading — optional: never fabricated. */
  date?: string;
  subtitle?: string;
  sections: ChangelogSection[];
}

// Regex patterns hoisted to module scope to avoid recompilation per line.
// Version heading shapes (all three historical formats):
//   ## v1.37.0 (2026-10-05) — subtitle         (newest — subtitle in heading)
//   ## v1.20.0 (2026-02-25)                    (older — bold subtitle line follows)
//   ## v1.11.4                                  (oldest — bare; date backfilled)
const RE_VERSION = /^## v([\d.]+)(?:\s+\((\d{4}-\d{2}-\d{2})\))?(?:\s*[—–-]\s*(.+))?$/;
const RE_SECTION = /^### (.+)$/;
const RE_BOLD_DASH = /^\*\*(.+?)\*\*\s*[—–-]\s*(.+)$/;
const RE_BOLD = /^\*\*(.+?)\*\*(.*)$/;
// Every capture group read with `!` in parseChangelog is mandatory in its
// pattern, so a successful match always carries it. Only RE_VERSION groups 2
// and 3 are optional, and those are tested before use.

/**
 * Parse CHANGELOG.md raw text into structured version data.
 *
 * Supports two formats:
 *   Newer: ## v1.24.6 / ### Section / - **Item** — Description
 *   Older: ## v1.20.0 (2026-02-25) / **Subtitle** / - bullet items (no ### sections)
 *
 * Bullets without a preceding ### section are collected into a fallback "Overview" section.
 */
export function parseChangelog(raw: string): ChangelogVersion[] {
  const versions: ChangelogVersion[] = [];
  let current: ChangelogVersion | null = null;
  let currentSection: ChangelogSection | null = null;
  let expectSubtitle = false;

  for (const line of raw.split('\n')) {
    const trimmed = line.trim();

    // Skip empty lines and horizontal rules
    if (trimmed === '' || trimmed === '---') {
      continue;
    }

    // Version header — all three shapes (see RE_VERSION). The em-dash heading
    // subtitle (group 3) is the card subtitle FALLBACK; a bold first line
    // (older format) still takes precedence via the expectSubtitle branch.
    const versionMatch = trimmed.match(RE_VERSION);
    if (versionMatch) {
      current = {
        version: versionMatch[1]!, // mandatory group
        ...(versionMatch[2] ? { date: versionMatch[2] } : {}),
        ...(versionMatch[3] ? { subtitle: versionMatch[3].trim() } : {}),
        sections: [],
      };
      versions.push(current);
      currentSection = null;
      expectSubtitle = true;
      continue;
    }

    // Subtitle: **bold text** (first non-empty line after version header)
    if (expectSubtitle && current) {
      expectSubtitle = false;
      if (trimmed.startsWith('**') && trimmed.endsWith('**') && !trimmed.startsWith('### ')) {
        current.subtitle = trimmed.slice(2, -2);
        continue;
      }
    }

    // Section header: ### Added, ### Fixed, etc.
    const sectionMatch = trimmed.match(RE_SECTION);
    if (sectionMatch && current) {
      currentSection = { name: sectionMatch[1]!, items: [] }; // mandatory group
      current.sections.push(currentSection);
      expectSubtitle = false;
      continue;
    }

    // Item: - **Title** — Description (or plain bullet)
    if (trimmed.startsWith('- ') && current) {
      // Create fallback "Overview" section if no ### section is active
      if (!currentSection) {
        currentSection = { name: 'Overview', items: [] };
        current.sections.push(currentSection);
      }

      const itemText = trimmed.slice(2);
      const boldMatch = itemText.match(RE_BOLD_DASH);
      if (boldMatch) {
        currentSection.items.push({
          title: boldMatch[1]!, // mandatory group
          description: boldMatch[2]!, // mandatory group
          isBold: true,
        });
      } else {
        // No em-dash split — treat entire text as title
        const plainBold = itemText.match(RE_BOLD);
        if (plainBold) {
          currentSection.items.push({
            title: plainBold[1]!, // mandatory group
            description: plainBold[2]!.trim(), // mandatory group (may be empty)
            isBold: true,
          });
        } else {
          currentSection.items.push({ title: itemText, description: '', isBold: false });
        }
      }
      continue;
    }

    // Bold subheadings in older entries (e.g., **Feature:** or **Changes:**)
    // Treated as a new section within the version
    if (trimmed.startsWith('**') && trimmed.endsWith('**') && current) {
      const heading = trimmed.slice(2, -2).replace(/:$/, '');
      currentSection = { name: heading, items: [] };
      current.sections.push(currentSection);
      continue;
    }

    // Plain paragraph text inside a version (older entries without bullets)
    // Skip table rows, top-level headers, and intro text before any version
    if (current && !trimmed.startsWith('#') && !trimmed.startsWith('|')) {
      if (!currentSection) {
        currentSection = { name: 'Overview', items: [] };
        current.sections.push(currentSection);
      }
      currentSection.items.push({ title: trimmed, description: '', isBold: false });
      continue;
    }

    // Skip any other lines (# header, intro text before versions, table rows)
  }

  return versions;
}

/**
 * Section name → badge colour classes.
 */
const SECTION_BADGE_CLASSES: Record<string, string> = {
  added: 'bg-green-100 text-green-700',
  features: 'bg-green-100 text-green-700',
  fixed: 'bg-orange-100 text-orange-700',
  changed: 'bg-blue-100 text-blue-700',
  enhanced: 'bg-blue-100 text-blue-700',
  security: 'bg-red-100 text-red-700',
  dependencies: 'bg-charcoal-50 text-charcoal-700',
  dashboard: 'bg-blue-100 text-blue-600',
  api: 'bg-blue-100 text-blue-600',
  mcp: 'bg-blue-100 text-blue-600',
  tests: 'bg-charcoal-50 text-charcoal-600',
  configuration: 'bg-charcoal-50 text-charcoal-600',
  overview: 'bg-charcoal-50 text-charcoal-600',
};

const DEFAULT_BADGE_CLASSES = 'bg-charcoal-50 text-charcoal-600';

export function getSectionBadgeClasses(sectionName: string): string {
  // Own entries only: a section named `Constructor` gets the default classes
  return ownEntry(SECTION_BADGE_CLASSES, sectionName.toLowerCase()) ?? DEFAULT_BADGE_CLASSES;
}

/**
 * Render text with inline `code` spans as React elements.
 * Splits on backtick pairs and alternates between plain text and <code> elements.
 */
export function renderInlineCode(text: string): ReactNode[] {
  if (!text.includes('`')) {
    return [text];
  }

  const parts = text.split('`');
  const result: ReactNode[] = [];

  for (let i = 0; i < parts.length; i++) {
    if (parts[i] === '') continue;

    if (i % 2 === 0) {
      // Plain text
      result.push(parts[i]);
    } else {
      // Code span
      result.push(
        createElement(
          'code',
          {
            key: `code-${i}`,
            className: 'rounded bg-muted px-1.5 py-0.5 font-mono text-tiny',
          },
          parts[i],
        ),
      );
    }
  }

  return result;
}
