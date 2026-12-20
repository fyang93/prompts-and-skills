import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Text, matchesKey } from "@earendil-works/pi-tui";
import { registerBot } from "./registration.ts";
import type { BotConfig } from "./types.ts";
import { validateConfig } from "./storage.ts";
import { renderQrCode } from "./qr.ts";

type ConnectedBot = BotConfig & { adminId?: string };

export async function connectBot(ctx: ExtensionContext, signal: AbortSignal): Promise<ConnectedBot | undefined> {
  if (signal.aborted) return;
  return ctx.ui.custom<ConnectedBot | undefined>((tui, _theme, _keys, done) => {
    const controller = new AbortController();
    const abort = () => { controller.abort(); finish(undefined); };
    let finished = false;
    const finish = (value: ConnectedBot | undefined) => {
      if (finished) return;
      finished = true;
      signal.removeEventListener("abort", abort);
      done(value);
    };
    let text = "正在获取飞书 / Lark 二维码… · Esc 取消";
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) { abort(); }
    else void registerBot({ brand: "feishu", signal: controller.signal,
      // Let the official page offer both creation and selection after scanning.
      allowExistingApp: true,
      onUrl(url, expiresIn) {
        if (finished) return;
        text = `用飞书 / Lark 扫码创建或连接机器人 · ${expiresIn}s · Esc 取消\n首次绑定时扫码账号将成为管理员，请勿分享二维码或链接。\n${renderQrCode(url)}\n若二维码显示不全，请加宽终端或打开：\n${url}`;
        tui.requestRender();
      },
    }).then((result) => {
      if (finished) return;
      const config = validateConfig({ version: 1, ...result });
      finish(result.adminId ? { ...config, adminId: result.adminId } : config);
    }).catch(() => {
      if (finished) return;
      text = "授权失败、被拒绝或已过期。按 Esc 返回并重新扫码。";
      tui.requestRender();
    });
    return {
      render: (width: number) => new Text(text, 0, 0).render(width),
      invalidate() {},
      handleInput(data: string) { if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) abort(); },
      dispose() { controller.abort(); signal.removeEventListener("abort", abort); },
    };
  });
}
