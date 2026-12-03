import { afterEach, describe, expect, it, vi } from "vitest";
import { privateR2 } from "./private-document-r2";

afterEach(() => {
  vi.unstubAllGlobals();
});
describe("restricted backup object boundary", () => {
  it("uses header signatures on a fixed HTTPS S3 origin, never public links or redirects", async () => {
    const fetcher = vi.fn<(input: Request) => Promise<Response>>(() =>
      Promise.resolve(new Response("synthetic")),
    );
    vi.stubGlobal("fetch", fetcher);
    const request = privateR2({
      account: "a".repeat(32),
      bucket: "synthetic-backups",
      accessKeyId: "synthetic-key-id-01",
      secretAccessKey: "synthetic-secret-only".repeat(3),
    });
    await request("backups/synthetic copy.gpg");
    const signed = fetcher.mock.calls[0]?.[0] as Request;
    expect(signed.url).toBe(
      `https://${"a".repeat(32)}.r2.cloudflarestorage.com/synthetic-backups/backups/synthetic%20copy.gpg`,
    );
    expect(signed.headers.get("authorization")).toContain("AWS4-HMAC-SHA256");
    expect(signed.url).not.toContain("synthetic-key-id");
    expect(signed.redirect).toBe("error");
    await expect(request("../another-bucket/private")).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
