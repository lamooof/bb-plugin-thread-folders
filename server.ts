import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

// Folders are native BB thread sections, which store only a name. The server
// each folder belongs to is kept here, keyed by section id.
const hostsKey = "folder-hosts";
const folderHostsSchema = z.record(z.string(), z.string());

// The sidebar order of folders, as folder keys. Folders missing from it go last.
const orderKey = "folder-order";
const folderOrderSchema = z.array(z.string().min(1)).max(1000);

export const contract = defineRpcContract({
  "folderOrder.get": { input: z.null(), output: folderOrderSchema },
  "folderOrder.set": {
    input: z.object({ order: folderOrderSchema }).strict(),
    output: folderOrderSchema,
  },
  "folderHosts.list": { input: z.null(), output: folderHostsSchema },
  "folderHosts.set": {
    input: z.object({ sectionId: z.string().min(1), hostId: z.string().min(1).nullable() }).strict(),
    output: folderHostsSchema,
  },
});

export default function activate(bb: BbPluginApi) {
  async function read() {
    const parsed = folderHostsSchema.safeParse(await bb.storage.kv.get(hostsKey));
    return parsed.success ? parsed.data : {};
  }

  bb.rpc.register(contract, {
    "folderOrder.get": async () => {
      const parsed = folderOrderSchema.safeParse(await bb.storage.kv.get(orderKey));
      return parsed.success ? parsed.data : [];
    },
    "folderOrder.set": async ({ order }) => {
      const unique = [...new Set(order)];
      await bb.storage.kv.set(orderKey, unique);
      return unique;
    },
    "folderHosts.list": () => read(),
    "folderHosts.set": async ({ sectionId, hostId }) => {
      const hosts = await read();
      if (hostId) hosts[sectionId] = hostId;
      else delete hosts[sectionId];
      await bb.storage.kv.set(hostsKey, hosts);
      return hosts;
    },
  });
}
