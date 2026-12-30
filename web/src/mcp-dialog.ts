// The desktop app's MCP dialog: whether AI assistants may control the window
// and run scripts in it, and how to connect them.
import type { Desktop, McpStatus } from './desktop';
import { messageOf } from './errors';

/** How long a Copy button says that it copied, in milliseconds. */
const COPIED_MS = 1500;

/** What the dialog says of the endpoint. */
export function stateLine(status: McpStatus): string {
  if (status.error) return `Not available: ${status.error}`;
  return status.enabled ? `Listening at ${status.url}` : 'Off: assistants cannot reach Keaton.';
}

/**
 * Opens the MCP dialog in `dialog`, whose fields it finds by their ids, on
 * what `app` says now; throws when the app does not say. A switch that the app
 * cannot set goes back to where it was, with the reason. `scripts` hears whether
 * assistants may run scripts each time the app says so.
 */
export async function showMcpDialog(dialog: HTMLDialogElement, app: Desktop, scripts: (allowed: boolean) => void): Promise<void> {
  const field = (id: string) => dialog.querySelector<HTMLInputElement>(`#${id}`)!;
  const [enabled, scripted, state] = [field('mcp-enabled'), field('mcp-scripts'), dialog.querySelector('#mcp-state')!];
  let status = await app.mcpStatus();

  const fill = () => {
    scripts(status.scripts);
    enabled.checked = status.enabled;
    scripted.checked = status.scripts;
    scripted.disabled = !status.enabled;
    state.textContent = stateLine(status);
    field('mcp-http').value = `claude mcp add --transport http --scope user keaton ${status.url}`;
    field('mcp-stdio').value = `"${status.executable}" --mcp-stdio`;
  };
  const ask = async (change: Promise<McpStatus>) => {
    try {
      status = await change;
      fill();
    } catch (err) {
      fill();
      state.textContent = `This could not be changed: ${messageOf(err)}`;
    }
  };

  fill();
  enabled.onchange = () => void ask(app.setMcpEnabled(enabled.checked));
  scripted.onchange = () => void ask(app.setMcpScripts(scripted.checked));
  dialog.querySelectorAll<HTMLButtonElement>('[data-copy]').forEach((button) => {
    button.onclick = () => {
      copyField(field(button.dataset.copy!));
      button.textContent = 'Copied';
      setTimeout(() => (button.textContent = 'Copy'), COPIED_MS);
    };
  });
  if (!dialog.open) dialog.showModal();
}

/** Puts the text of `field` on the clipboard, the older way too, which web views without the newer one have. */
function copyField(field: HTMLInputElement) {
  field.select();
  document.execCommand('copy');
  void navigator.clipboard?.writeText(field.value).catch(() => {});
}
