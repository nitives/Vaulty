export function safeExternalHref(value?: string | null): string | null {
  if (!value) {
    return null;
  }

  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

// Prefer the site's own branding, with a readable fallback for older links.
export function getLinkSiteName(href: string, siteName?: string): string {
  if (siteName?.trim()) return siteName.trim();

  try {
    const hostname = new URL(href).hostname.toLowerCase().replace(/^www\./, "");
    const brands: Record<string, string> = {
      "youtube.com": "YouTube",
      "youtu.be": "YouTube",
      "x.com": "X",
      "twitter.com": "X",
      "github.com": "GitHub",
      "reddit.com": "Reddit",
      "linkedin.com": "LinkedIn",
    };
    for (const [domain, brand] of Object.entries(brands)) {
      if (hostname === domain || hostname.endsWith(`.${domain}`)) return brand;
    }

    const parts = hostname.split(".");
    // Handle common country-code domains such as example.co.uk.
    const hasCountrySuffix = parts.length > 2 &&
      parts.at(-1)?.length === 2 && /^(co|com|org|net|gov|ac)$/.test(parts.at(-2) ?? "");
    const name = parts.at(hasCountrySuffix ? -3 : -2) || parts[0];
    return name.split(/[-_]/).map((word) =>
      word.charAt(0).toUpperCase() + word.slice(1),
    ).join(" ") || "Link";
  } catch {
    return "Link";
  }
}
