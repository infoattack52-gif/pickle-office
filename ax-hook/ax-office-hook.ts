import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

// 오피스맵 🧠 AX 전용 방이 메시지를 저장한 직후 호출하는 실시간 웹훅.
// · 호출자 확인: Authorization: Bearer <Firebase ID 토큰> 이 허용 계정인지 서버에서 검증한다.
// · 게시된 text 는 믿지 않고 id 로 rooms/ax/messages/<id> 를 다시 읽어 @AX전문가 답을 만든다.
const DB = "https://pickle-office-hub-default-rtdb.asia-southeast1.firebasedatabase.app";
const Body = z.object({
  id: z.string().min(1).max(100).regex(/^[A-Za-z0-9_-]+$/).optional(),
  messageId: z.string().min(1).max(100).regex(/^[A-Za-z0-9_-]+$/).optional(),
});
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Max-Age": "86400",
};
const json = (d: unknown, status = 200) => Response.json(d, { status, headers: cors });

export const Route = createFileRoute("/api/public/ax-office-hook")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204, headers: cors }),
      GET: async () => json({ ok: true, service: "ax-office-hook" }),
      POST: async ({ request }) => {
        const { handleAxOfficeHook, verifyAxCaller } = await import("@/lib/ai/ax-office-hook.server");
        if (!(await verifyAxCaller(request.headers.get("authorization")))) {
          return json({ ok: false, error: "unauthorized" }, 401);
        }
        const parsed = Body.safeParse(await request.json().catch(() => ({})));
        if (!parsed.success) return json({ ok: false, error: "invalid body" }, 400);
        const id = parsed.data.id ?? parsed.data.messageId;
        if (!id) return json({ ok: false, error: "id is required" }, 400);
        const r = await handleAxOfficeHook(DB, id);
        return json(r);
      },
    },
  },
});
