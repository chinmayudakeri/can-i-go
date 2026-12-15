import site from "../../data/site.json";

/**
 * The deployed site's address, from data/site.json ("url", for example "https://can-i-go.example"; set it
 * when you deploy). Used for the sitemap and absolute link-preview URLs; while it's empty the sitemap is
 * empty and links stay relative. Not an environment variable: frontend code never reads those.
 */
export function siteUrl(raw: string | undefined = site.url): URL | null {
  const value = raw?.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? new URL(url.origin) : null;
  } catch {
    return null;
  }
}
