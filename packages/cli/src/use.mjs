// scute use: the client to work in from now on, instead of -w each time.
import { UsageError } from "./args.mjs";
import { client } from "./api.mjs";
import { readCredentials, useWorkspace, usedWorkspace } from "./config.mjs";
import { clean, print, table } from "./io.mjs";

export async function use(words, flags) {
  if (process.env.SCUTE_TOKEN) throw new UsageError("With SCUTE_TOKEN set, say the client each time: -w <client>");
  const saved = readCredentials();
  if (!saved) throw new UsageError("Not signed in. Run: scute login");
  if (flags.clear) {
    useWorkspace(null);
    return print("Back in your own workspace.");
  }
  const { own, workspaces } = await client(saved).workspaces();
  if (!words.length) {
    if (flags.json) return print(JSON.stringify(workspaces, null, 2));
    const at = usedWorkspace() ?? own;
    return table(["", "CLIENT", "NAME"], workspaces.map((w) => [w.slug === at ? "*" : "", w.slug, w.name]));
  }
  const asked = words.join(" ").toLowerCase();
  const exact = workspaces.filter((w) => w.slug === asked);
  const found = exact.length ? exact : workspaces.filter((w) => w.name.toLowerCase() === asked);
  if (!found.length) throw new UsageError(`No client "${words.join(" ")}". See them: scute use`);
  if (found.length > 1) throw new UsageError(`More than one client is named that. Use one of: ${found.map((w) => w.slug).join(", ")}`);
  useWorkspace(found[0].slug === own ? null : found[0].slug);
  print(`Working in ${clean(found[0].name)} (${found[0].slug}).`);
}
