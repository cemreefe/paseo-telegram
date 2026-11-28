import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const connectionRpc = defineRpc({
  name: "telegram.connection",
  input: z.object({}),
  output: z.object({ state: z.string(), error: z.string().optional() }),
});
