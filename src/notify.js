/**
 * Alerts without accounts or email setup:
 * - ntfy: free phone push notifications. Subscribe to your private topic in the ntfy app.
 * - Discord or Slack: an incoming webhook URL for a channel you own.
 */

export const isTopic = (t) => typeof t === "string" && /^[A-Za-z0-9_-]{12,64}$/.test(t);
export const isWebhook = (u) =>
  typeof u === "string" && /^https:\/\/(?:discord\.com|discordapp\.com)\/api\/webhooks\/\d+\/[\w-]+$|^https:\/\/hooks\.slack\.com\/services\/[\w/]+$/.test(u);

export async function notify(watch, jobs) {
  if (!jobs.length) return 0;
  const lines = jobs.slice(0, 8).map((j) => `• ${j.title} at ${j.company}${j.location ? ` (${j.location})` : ""}`);
  if (jobs.length > 8) lines.push(`…and ${jobs.length - 8} more`);
  const title = jobs.length === 1 ? `New role: ${jobs[0].title} at ${jobs[0].company}` : `${jobs.length} new roles on your watch`;
  let sent = 0;

  if (isTopic(watch.ntfy)) {
    const r = await fetch(`https://ntfy.sh/${watch.ntfy}`, {
      method: "POST",
      headers: { Title: asciiHeader(title), Click: jobs[0].url ?? "", Tags: "briefcase" },
      body: lines.join("\n"),
    }).catch(() => null);
    if (r?.ok) sent++;
  }
  if (isWebhook(watch.webhook)) {
    const text = `**${title}**\n${jobs.slice(0, 8).map((j) => `• [${j.title}](${j.url}) at ${j.company}${j.location ? ` (${j.location})` : ""}`).join("\n")}`;
    const slack = watch.webhook.includes("hooks.slack.com");
    const r = await fetch(watch.webhook, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(slack ? { text: text.replace(/\*\*/g, "*").replace(/\[(.+?)\]\((.+?)\)/g, "<$2|$1>") } : { content: text.slice(0, 1900) }),
    }).catch(() => null);
    if (r?.ok) sent++;
  }
  return sent;
}

// HTTP headers must be plain ASCII.
const asciiHeader = (s) => s.normalize("NFKD").replace(/[^\x20-\x7E]/g, "").slice(0, 200);
