// invoice/drive.mjs
var API = "https://www.googleapis.com/drive/v3";
var UPLOAD = "https://www.googleapis.com/upload/drive/v3";
var FOLDER_MIME = "application/vnd.google-apps.folder";
var FILE_FIELDS = "id,name,mimeType,size,md5Checksum,createdTime,modifiedTime,parents,trashed,owners(emailAddress),lastModifyingUser(emailAddress)";
async function googleAccessToken({ fetch, clientId, clientSecret, refreshToken }) {
  if (!clientId || !clientSecret || !refreshToken) return { ok: false, error: "drive_not_configured" };
  try {
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: "refresh_token" }).toString()
    });
    if (!r.ok) return { ok: false, error: "drive_auth_" + r.status };
    const j = await r.json();
    return j.access_token ? { ok: true, token: j.access_token } : { ok: false, error: "drive_auth_no_token" };
  } catch {
    return { ok: false, error: "drive_auth_network" };
  }
}
var q = (s) => String(s).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
function createDrive({ fetch, getToken }) {
  let token = null;
  const driveOf = /* @__PURE__ */ new Map();
  async function call(path, init = {}, raw = false) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!token) {
        const t = await getToken();
        if (!t.ok) {
          const e = new Error(t.error);
          e.code = t.error;
          throw e;
        }
        token = t.token;
      }
      const r = await fetch((path.startsWith(UPLOAD) ? "" : API) + path, { ...init, headers: { ...init.headers || {}, authorization: "Bearer " + token } });
      if (r.status === 401 && attempt === 0) {
        token = null;
        continue;
      }
      if (raw) return r;
      let body = null;
      try {
        body = await r.json();
      } catch {
        body = null;
      }
      return { status: r.status, body };
    }
  }
  const common = "supportsAllDrives=true&includeItemsFromAllDrives=true";
  async function scope(folderId) {
    if (!driveOf.has(folderId)) {
      const r = await call(`/files/${encodeURIComponent(folderId)}?fields=id,driveId&supportsAllDrives=true`);
      if (r.status !== 200) return "";
      driveOf.set(folderId, r.body && r.body.driveId || null);
    }
    const id = driveOf.get(folderId);
    return id ? "&corpora=drive&driveId=" + encodeURIComponent(id) : "";
  }
  return {
    // opts.createdAfter (ISO time): only files put there at or after it (used for the store folder itself).
    async listFolder(folderId, pageToken, opts) {
      let query = `'${q(folderId)}' in parents and trashed=false and mimeType!='${FOLDER_MIME}'`;
      if (opts && opts.createdAfter != null) {
        const v = String(opts.createdAfter), t = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(v) ? new Date(v) : null;
        if (!t || !Number.isFinite(t.getTime())) throw new Error("bad_value");
        query += ` and createdTime >= '${t.toISOString()}'`;
      }
      const p = new URLSearchParams({
        q: query,
        fields: `nextPageToken,files(${FILE_FIELDS})`,
        pageSize: "100",
        orderBy: "createdTime"
      });
      if (pageToken) p.set("pageToken", pageToken);
      const r = await call("/files?" + p + "&" + common + await scope(folderId));
      if (r.status !== 200) {
        const e = new Error("drive_list_" + r.status);
        e.status = r.status;
        throw e;
      }
      return { files: r.body.files || [], next: r.body.nextPageToken || null };
    },
    // opts.appProperties: also the appProperties (an FTM original checks that it is the one it pinned, below).
    async get(fileId, opts) {
      const fields = FILE_FIELDS + (opts && opts.appProperties ? ",appProperties" : "");
      const r = await call(`/files/${encodeURIComponent(fileId)}?fields=${encodeURIComponent(fields)}&supportsAllDrives=true`);
      const errs = r.body && r.body.error && Array.isArray(r.body.error.errors) ? r.body.error.errors : [];
      const limited = r.status === 403 && errs.some((e) => /rateLimitExceeded/i.test(String(e && e.reason || "")));
      return { status: r.status, file: r.status === 200 ? r.body : null, limited };
    },
    async download(fileId) {
      const r = await call(`/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`, {}, true);
      if (r.status !== 200) {
        const e = new Error("drive_download_" + r.status);
        e.status = r.status;
        throw e;
      }
      return new Uint8Array(await r.arrayBuffer());
    },
    async update(fileId, { name, addParents, removeParents }) {
      const p = new URLSearchParams({ fields: FILE_FIELDS, supportsAllDrives: "true" });
      if (addParents) p.set("addParents", addParents);
      if (removeParents) p.set("removeParents", removeParents);
      const r = await call(`/files/${encodeURIComponent(fileId)}?${p}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(name ? { name } : {}) });
      if (r.status !== 200) {
        const e = new Error("drive_update_" + r.status);
        e.status = r.status;
        throw e;
      }
      return r.body;
    },
    async findFolders(parentId, name) {
      const p = new URLSearchParams({ q: `'${q(parentId)}' in parents and name='${q(name)}' and mimeType='${FOLDER_MIME}' and trashed=false`, fields: "files(id,name)" });
      const r = await call("/files?" + p + "&" + common + await scope(parentId));
      if (r.status !== 200) {
        const e = new Error("drive_list_" + r.status);
        e.status = r.status;
        throw e;
      }
      return r.body.files || [];
    },
    async createFolder(parentId, name) {
      const r = await call("/files?supportsAllDrives=true&fields=id,name", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] })
      });
      if (r.status !== 200) {
        const e = new Error("drive_create_" + r.status);
        e.status = r.status;
        throw e;
      }
      return r.body;
    },
    // One file ID made by Drive before the upload (Codex 2026-12-09 #272): the receipt keeps it, so every try uploads under that one ID
    // and a second file can never be made for it (Drive refuses a second file with the same ID).
    async generateId() {
      const r = await call("/files/generateIds?count=1&space=drive&type=files");
      const id = r.status === 200 && r.body && Array.isArray(r.body.ids) ? r.body.ids[0] : null;
      if (!id) {
        const e = new Error("drive_generate_ids_" + r.status);
        e.status = r.status;
        throw e;
      }
      return id;
    },
    // A new file in a folder (a receipt FTM sent, UI案114 段階 2). appProperties let a retry find the file it made before (below);
    // id: the ID made by generateId (above).
    async upload({ parentId, name, mime, bytes, appProperties, id }) {
      const boundary = "fgo-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
      const enc = new TextEncoder();
      const head = enc.encode(`--${boundary}\r
content-type: application/json; charset=UTF-8\r
\r
` + JSON.stringify({ ...id ? { id } : {}, name, mimeType: mime, parents: [parentId], appProperties: appProperties || {} }) + `\r
--${boundary}\r
content-type: ${mime}\r
\r
`);
      const tail = enc.encode(`\r
--${boundary}--`);
      const body = new Uint8Array(head.length + bytes.length + tail.length);
      body.set(head, 0);
      body.set(bytes, head.length);
      body.set(tail, head.length + bytes.length);
      const r = await call(
        UPLOAD + "/files?uploadType=multipart&supportsAllDrives=true&fields=" + encodeURIComponent(FILE_FIELDS + ",appProperties"),
        { method: "POST", headers: { "content-type": "multipart/related; boundary=" + boundary }, body }
      );
      if (r.status !== 200) {
        const e = new Error("drive_upload_" + r.status);
        e.status = r.status;
        throw e;
      }
      return r.body;
    },
    // Files in a folder that carry one appProperty (set by upload above).
    async findByAppProperty(folderId, key, value) {
      const p = new URLSearchParams({
        q: `'${q(folderId)}' in parents and trashed=false and appProperties has { key='${q(key)}' and value='${q(value)}' }`,
        fields: `files(${FILE_FIELDS},appProperties)`,
        pageSize: "10"
      });
      const r = await call("/files?" + p + "&" + common + await scope(folderId));
      if (r.status !== 200) {
        const e = new Error("drive_list_" + r.status);
        e.status = r.status;
        throw e;
      }
      return r.body.files || [];
    },
    async listNames(folderId) {
      const names = [];
      let pageToken = null;
      do {
        const p = new URLSearchParams({ q: `'${q(folderId)}' in parents and trashed=false`, fields: "nextPageToken,files(id,name)", pageSize: "1000" });
        if (pageToken) p.set("pageToken", pageToken);
        const r = await call("/files?" + p + "&" + common + await scope(folderId));
        if (r.status !== 200) {
          const e = new Error("drive_list_" + r.status);
          e.status = r.status;
          throw e;
        }
        (r.body.files || []).forEach((f) => names.push({ id: f.id, name: f.name }));
        pageToken = r.body.nextPageToken || null;
      } while (pageToken);
      return names;
    }
  };
}

// invoice/decimal.mjs
var SCALE = 6;
var TEN = 10n;
var S = TEN ** BigInt(SCALE);

// invoice/dates.mjs
var HST_OFFSET_MS = 10 * 3600 * 1e3;
function validYmd(s, { min = "2020-01-01", max = "2100-12-31" } = {}) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s ?? ""));
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return false;
  return s >= min && s <= max;
}

// invoice/units.mjs
var S2 = 10n ** BigInt(SCALE);
var F = 10n ** 10n;
var UNIT_DEFS = {
  g: { family: "mass", base: "g", factor: 1n * F },
  kg: { family: "mass", base: "g", factor: 1000n * F },
  lb: { family: "mass", base: "g", factor: 4535923700000n },
  // 453.59237 g
  oz: { family: "mass", base: "g", factor: 283495231250n },
  // 28.349523125 g
  ml: { family: "volume", base: "ml", factor: 1n * F },
  l: { family: "volume", base: "ml", factor: 1000n * F },
  gal: { family: "volume", base: "ml", factor: 37854117840000n },
  // US gallon 3785.411784 ml
  qt: { family: "volume", base: "ml", factor: 9463529460000n },
  // US quart
  floz: { family: "volume", base: "ml", factor: 295735295625n },
  // 29.5735295625 ml
  ea: { family: "count", base: "ea", factor: 1n * F }
};

// invoice/rules.mjs
var REASONS = {
  unreadable: ["\u8AAD\u307F\u53D6\u308C\u306A\u3044\uFF08\u30D4\u30F3\u307C\u3051\u30FB\u6697\u3044\u30FB\u5207\u308C\u3066\u3044\u308B\uFF09", "Not legible"],
  ai_failed: ["AI\u306E\u8AAD\u307F\u53D6\u308A\u306B\u5931\u6557", "Reading failed"],
  ai_truncated: ["\u8AAD\u307F\u53D6\u308A\u304C\u9014\u4E2D\u3067\u5207\u308C\u305F", "Reading was cut off"],
  multiple_documents: ["1\u3064\u306E\u30D5\u30A1\u30A4\u30EB\u306B\u8907\u6570\u306E\u66F8\u985E", "Several documents in one file"],
  doc_type_unknown: ["\u66F8\u985E\u306E\u7A2E\u985E\u304C\u5206\u304B\u3089\u306A\u3044", "Document type unknown"],
  receipt_route: ["\u30EC\u30B7\u30FC\u30C8\uFF08\u4F1A\u793E\u30AB\u30FC\u30C9\u30FB\u7ACB\u66FF\u306F\u793E\u54E1\u5225\u306E\u7BA1\u7406\u3078\uFF09", "Receipt (card/reimbursement receipts use the employee folders)"],
  statement: ["Statement\uFF08\u7167\u5408\u7528\u30FB\u4ED5\u5165\u8A08\u4E0A\u3057\u306A\u3044\uFF09", "Statement (for reconciliation only, not a purchase)"],
  credit_memo: ["Credit memo\uFF08\u5143\u306E invoice \u3068\u7D10\u3065\u3051\u304C\u5FC5\u8981\uFF09", "Credit memo (link to the original invoice)"],
  vendor_unknown: ["\u696D\u8005\u304C\u30DE\u30B9\u30BF\u30FC\u3068\u4E00\u81F4\u3057\u306A\u3044", "Vendor not in the master"],
  vendor_kind_unset: ["\u696D\u8005\u306E\u300C\u98DF\u6750\uFF0F\u98DF\u6750\u4EE5\u5916\u300D\u304C\u672A\u8A2D\u5B9A", "Vendor food/non-food not set"],
  store_mismatch: ["\u5B9B\u5148\u304C\u5225\u306E\u5E97\u8217\uFF08\u81EA\u52D5\u3067\u4ED8\u3051\u66FF\u3048\u306A\u3044\uFF09", "Addressed to another store (never reassigned automatically)"],
  ship_to_unrecognized: ["\u5B9B\u5148\u304C\u5E97\u8217\u306E\u767B\u9332\u540D\u30FB\u4F4F\u6240\u3068\u4E00\u81F4\u3057\u306A\u3044", "Ship-to does not match the store"],
  multi_store: ["\u8907\u6570\u5E97\u8217\u5206\u3092\u542B\u3080", "Covers several stores"],
  invoice_no_missing: ["invoice\u756A\u53F7\u304C\u306A\u3044", "No invoice number"],
  date_missing: ["\u8ACB\u6C42\u65E5\u304C\u306A\u3044", "No invoice date"],
  date_unreadable: ["\u8ACB\u6C42\u65E5\u304C\u8AAD\u3081\u306A\u3044", "Invoice date not legible"],
  date_disagree: ["\u8ACB\u6C42\u65E5\u306E\u8AAD\u307F\u304C\u4E00\u81F4\u3057\u306A\u3044", "Invoice date reading disagrees"],
  delivery_date_invalid: ["\u7D0D\u54C1\u65E5\u304C\u8AAD\u3081\u306A\u3044", "Delivery date not legible"],
  currency: ["\u901A\u8CA8\u304C USD \u3067\u306A\u3044\u3001\u307E\u305F\u306F\u4E0D\u660E", "Currency is not USD or unknown"],
  total_missing: ["\u8ACB\u6C42\u5408\u8A08\u304C\u306A\u3044", "No invoice total"],
  total_mismatch: ["\u660E\u7D30\u3068\u7A0E\u30FB\u9001\u6599\u30FB\u5272\u5F15\u306E\u5408\u8A08\u304C\u8ACB\u6C42\u5408\u8A08\u3068\u4E00\u81F4\u3057\u306A\u3044", "Lines plus charges do not equal the total"],
  discount_allocation: ["\u5168\u4F53\u5024\u5F15\u304D\u306E\u914D\u8CE6\u65B9\u6CD5\u304C\u672A\u8A2D\u5B9A", "Invoice discount allocation not set"],
  mixed_tax: ["\u8AB2\u7A0E\u30FB\u975E\u8AB2\u7A0E\u306E\u660E\u7D30\u304C\u6DF7\u5728", "Taxable and non-taxable lines mixed"],
  missing_pages: ["\u30DA\u30FC\u30B8\u4E0D\u8DB3\u306E\u7591\u3044", "Pages may be missing"],
  no_lines: ["\u660E\u7D30\u304C\u306A\u3044", "No line items"],
  closed_month: ["\u7DE0\u3081\u6E08\u307F\u306E\u6708\uFF08\u7D4C\u7406\u306E\u8ABF\u6574\u51E6\u7406\u3078\uFF09", "Closed month (accounting adjustment)"],
  duplicate_certain: ["\u540C\u3058 invoice \u304C\u767B\u9332\u6E08\u307F\uFF08\u8A08\u4E0A\u3057\u306A\u3044\uFF09", "Already registered (not posted again)"],
  same_number_different: ["\u540C\u3058\u756A\u53F7\u3067\u5185\u5BB9\u304C\u9055\u3046\uFF08\u8A02\u6B63\u7248\u304B\u5225\u66F8\u985E\uFF09", "Same number, different content"],
  duplicate_candidate: ["\u91CD\u8907\u306E\u53EF\u80FD\u6027", "Possible duplicate"],
  app_duplicate_candidate: ["\u30A2\u30D7\u30EA\u3067\u767B\u9332\u6E08\u307F\u306E\u53EF\u80FD\u6027", "May already be registered in the app"],
  original_replaced: ["\u540C\u3058\u30D5\u30A1\u30A4\u30EB\u306E\u4E2D\u8EAB\u304C\u5DEE\u3057\u66FF\u3048\u3089\u308C\u305F\uFF08\u524D\u306E\u7248\u3068\u898B\u6BD4\u3079\u308B\uFF09", "The file was overwritten with new content (compare with the earlier version)"],
  // UI案114 段階 2 (Moto 2026-12-08 の 2・7): the amount an employee entered in FTM for a receipt is not the total read from it.
  ftm_amount_differs: ["FTM \u3067\u5165\u308C\u305F\u91D1\u984D\u3068\u30EC\u30B7\u30FC\u30C8\u306E\u5408\u8A08\u304C\u9055\u3046", "The total differs from the amount entered in FTM"],
  // Moto 2026-10-14 (UI案50 5A): a packing list is treated as an invoice and a same-delivery invoice is a possible duplicate.
  // It always waits for a person (never posted automatically: the invoice of the same delivery may differ in date or total).
  packing_list: ["Packing list\uFF08invoice \u3068\u3057\u3066\u6271\u3046\u30FB\u81EA\u52D5\u3067\u306F\u53CD\u6620\u3057\u306A\u3044\uFF09", "Packing list (treated as an invoice; not posted automatically)"],
  // A person chose the store for this file (UI案50 段階 1): it is never posted automatically.
  store_assigned: ["\u5E97\u8217\u3092\u4EBA\u304C\u9078\u3093\u3060\uFF08\u81EA\u52D5\u3067\u306F\u53CD\u6620\u3057\u306A\u3044\uFF09", "Store chosen by a person (not posted automatically)"],
  // line_value_missing is no longer produced (it also covered an unreadable amount before 2026-10-07). Documents read
  // earlier may still carry it, so it holds like line_amount_missing (Codex R7) until a correction re-checks the lines.
  line_value_missing: ["\u6570\u91CF\u30FB\u5358\u4FA1\u30FB\u91D1\u984D\u306E\u3069\u308C\u304B\u304C\u8AAD\u3081\u306A\u3044\u660E\u7D30\uFF08\u524D\u306E\u7248\u306E\u8AAD\u307F\u53D6\u308A\uFF09", "Line quantity, price or amount missing (earlier reading)"],
  line_qty_price_missing: ["\u6570\u91CF\u30FB\u5358\u4FA1\u304C\u8AAD\u3081\u306A\u3044\u660E\u7D30\uFF08\u91D1\u984D\u306F\u8AAD\u3081\u305F\uFF09", "Line quantity or price missing (amount read)"],
  line_amount_missing: ["\u660E\u7D30\u306E\u91D1\u984D\u304C\u8AAD\u3081\u306A\u3044\uFF08\u5408\u8A08\u3092\u660E\u7D30\u3067\u78BA\u304B\u3081\u3089\u308C\u306A\u3044\uFF09", "Line amount missing (the total cannot be checked against the lines)"],
  line_math: ["\u6570\u91CF\xD7\u5358\u4FA1\u304C\u660E\u7D30\u91D1\u984D\u3068\u4E00\u81F4\u3057\u306A\u3044", "Quantity \xD7 price does not equal the line amount"],
  zero_price: ["\u5358\u4FA1\u307E\u305F\u306F\u91D1\u984D\u304C 0", "Zero price or amount"],
  negative_line: ["\u30DE\u30A4\u30CA\u30B9\u306E\u660E\u7D30\uFF08\u8FD4\u54C1\u306A\u3069\uFF09", "Negative line (return etc.)"],
  catch_weight: ["\u91CD\u91CF\u3067\u8ACB\u6C42\u3059\u308B\u660E\u7D30\uFF08\u30AD\u30E3\u30C3\u30C1\u30A6\u30A7\u30A4\u30C8\uFF09", "Catch-weight line"],
  unmapped: ["\u5546\u54C1\u30DE\u30B9\u30BF\u30FC\u306B\u5BFE\u5FDC\u304C\u306A\u3044\uFF08\u65B0\u5546\u54C1\uFF09", "Not mapped to a product (new item)"],
  map_ambiguous: ["\u5BFE\u5FDC\u3059\u308B\u5546\u54C1\u304C\u8907\u6570\u3042\u308B", "Several products match"],
  map_unverified: ["\u5546\u54C1\u306E\u5BFE\u5FDC\u304C\u672A\u78BA\u8A8D", "Product mapping not verified"],
  unit_mismatch: ["\u4ED5\u5165\u5358\u4F4D\u304C\u5BFE\u5FDC\u8868\u3068\u9055\u3046", "Purchase unit differs from the mapping"],
  unit_unverified: ["\u4ED5\u5165\u5358\u4F4D\u304C\u5370\u5B57\u3055\u308C\u3066\u3044\u306A\u3044", "Purchase unit not printed"],
  spec_changed: ["\u898F\u683C\u30FB\u5165\u6570\u304C\u5BFE\u5FDC\u8868\u3068\u9055\u3046\uFF08\u5024\u4E0A\u304C\u308A\u3068\u533A\u5225\uFF09", "Pack/spec differs from the mapping"],
  no_price_ref: ["\u6BD4\u8F03\u3067\u304D\u308B\u524D\u56DE\u306E\u5358\u4FA1\u304C\u306A\u3044", "No earlier price to compare"],
  price_jump: ["\u5358\u4FA1\u304C\u524D\u56DE\u304B\u3089\u5927\u304D\u304F\u5909\u308F\u3063\u305F", "Price changed sharply"],
  mode_review_store: ["\u5E97\u8217\u306F\u78BA\u8A8D\u30E2\u30FC\u30C9", "Store is in review mode"],
  mode_review_vendor: ["\u696D\u8005\u306F\u78BA\u8A8D\u30E2\u30FC\u30C9", "Vendor is in review mode"],
  mode_review_item: ["\u5546\u54C1\u306F\u78BA\u8A8D\u30E2\u30FC\u30C9", "Item is in review mode"],
  intake_not_started: ["\u904B\u7528\u958B\u59CB\u524D\u306E\u305F\u3081\u81EA\u52D5\u53CD\u6620\u3057\u306A\u3044", "Before the start date"]
};
var INFO_REASONS = [
  "unmapped",
  "map_ambiguous",
  "map_unverified",
  "unit_mismatch",
  "unit_unverified",
  "spec_changed",
  "no_price_ref",
  "price_jump",
  "mode_review_item",
  "catch_weight",
  "line_math",
  "zero_price",
  "negative_line",
  "line_qty_price_missing",
  "discount_allocation",
  "mixed_tax"
];
var INFO = new Set(INFO_REASONS);
var COMPLETE_KNOWN_REASONS = [...INFO_REASONS, "mode_review_vendor", "ship_to_unrecognized"];
var COMPLETE_KNOWN = new Set(COMPLETE_KNOWN_REASONS);

// invoice/naming.mjs
var EXCEPTION_LABELS = [
  ["store_mismatch", "\u5E97\u8217\u9055\u3044"],
  ["multi_store", "\u8907\u6570\u5E97\u8217"],
  ["ship_to_unrecognized", "\u5B9B\u5148\u4E0D\u660E"],
  ["store_assigned", "\u5E97\u8217\u78BA\u8A8D"],
  ["mode_review_store", "\u5E97\u8217\u78BA\u8A8D"],
  ["vendor_unknown", "\u696D\u8005\u4E0D\u660E"],
  ["vendor_kind_unset", "\u98DF\u6750\u533A\u5206\u4E0D\u660E"],
  ["mode_review_vendor", "\u696D\u8005\u78BA\u8A8D"],
  ["date_missing", "\u65E5\u4ED8\u4E0D\u660E"],
  ["date_unreadable", "\u65E5\u4ED8\u4E0D\u660E"],
  ["date_disagree", "\u65E5\u4ED8\u4E0D\u4E00\u81F4"],
  ["delivery_date_invalid", "\u7D0D\u54C1\u65E5\u4E0D\u660E"],
  ["closed_month", "\u7DE0\u3081\u6E08\u307F\u6708"],
  ["total_missing", "\u5408\u8A08\u4E0D\u660E"],
  ["total_mismatch", "\u5408\u8A08\u4E0D\u4E00\u81F4"],
  ["line_amount_missing", "\u660E\u7D30\u91D1\u984D\u4E0D\u660E"],
  ["line_value_missing", "\u660E\u7D30\u91D1\u984D\u4E0D\u660E"],
  ["no_lines", "\u660E\u7D30\u306A\u3057"],
  ["currency", "\u901A\u8CA8\u4E0D\u660E"],
  ["invoice_no_missing", "\u756A\u53F7\u4E0D\u660E"],
  ["ftm_amount_differs", "\u7533\u544A\u984D\u3068\u9055\u3046"],
  ["duplicate_certain", "\u91CD\u8907"],
  ["same_number_different", "\u756A\u53F7\u91CD\u8907"],
  ["duplicate_candidate", "\u91CD\u8907\u306E\u7591\u3044"],
  ["app_duplicate_candidate", "\u91CD\u8907\u306E\u7591\u3044"],
  ["original_replaced", "\u5DEE\u3057\u66FF\u3048"],
  ["doc_type_unknown", "\u7A2E\u985E\u4E0D\u660E"],
  ["receipt_route", "\u30EC\u30B7\u30FC\u30C8"],
  ["statement", "Statement"],
  ["credit_memo", "\u30AF\u30EC\u30B8\u30C3\u30C8\u30E1\u30E2"],
  ["packing_list", "\u7D0D\u54C1\u66F8"],
  ["multiple_documents", "\u8907\u6570\u66F8\u985E"],
  ["missing_pages", "\u30DA\u30FC\u30B8\u4E0D\u8DB3"],
  ["unreadable", "\u8AAD\u3081\u306A\u3044"],
  ["ai_failed", "\u8AAD\u53D6\u5931\u6557"],
  ["ai_truncated", "\u8AAD\u53D6\u9014\u4E2D"]
];
var LABEL_OF = new Map(EXCEPTION_LABELS);
var LABEL_RANK = new Map(EXCEPTION_LABELS.map(([c], i) => [c, i]));
var appPart = (v, max = 60) => cutText(String(v ?? "").normalize("NFC").replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim().replace(/[\/\\:*?"<>|]+/g, "_").replace(/\s+/g, "_").replace(/_{2,}/g, "_"), max);
var cutText = (s, max) => Array.from(s).slice(0, max).join("").replace(/[._、。，．,・\s-]+$/, "");
var RECEIPT_CONTENT = { food: "\u4ED5\u5165\u308C\u30FB\u4ED5\u8FBC\u307F", supply: "\u5099\u54C1\u30FB\u6D88\u8017\u54C1", repair: "\u4FEE\u7E55\u30FB\u8A2D\u5099" };
function receiptContent({ category, purpose } = {}) {
  if (Object.hasOwn(RECEIPT_CONTENT, String(category))) return RECEIPT_CONTENT[category];
  const text = String(purpose ?? "").trim(), head = /^【([^】]+)】/.exec(text);
  return appPart(head ? head[1] : text.replace(/[【】]/g, ""), 20) || (category === "mixed" ? "\u8907\u6570\u8CBB\u76EE" : "\u305D\u306E\u4ED6");
}
var receiptFields = (r) => ({ person: r.person, date: r.date, store: r.store, category: r.category, purpose: r.purpose, amountCents: r.amount_cents });
function receiptName({ person, date, store, category, purpose, amountCents, ext, part, version, correction }) {
  const e = String(ext || "").toLowerCase().replace(/[^a-z0-9]/g, ""), s = appPart(store, 24), n = Number(amountCents);
  if (!e || !s || !validYmd(date)) return null;
  let base = [
    appPart(person, 40) || "\u672A\u5272\u5F53",
    date,
    s,
    receiptContent({ category, purpose }),
    amountCents != null && Number.isFinite(n) && n > 0 ? (n / 100).toFixed(2) : ""
  ].filter(Boolean).join("_");
  if (Number(part) > 0) base += "_p" + Math.floor(Number(part));
  if (Number(version) >= 2) base += "_v" + Math.floor(Number(version));
  return (correction ? "\u8A02\u6B63_" : "") + base + "." + e;
}

// supabase/functions/ftm-expense/handler.mjs
var MAX_FILE_BYTES = 10 * 1048576;
var MAX_BODY_CHARS = 145e5;
var EXT = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" };
var FOLDER_NAME = "FTM Receipts";
var EV = /^EV-[A-Za-z0-9_-]{4,60}$/;
var RQ = /^[A-Za-z0-9_-]{4,64}$/;
var MAX_FILES = 5;
var ERR = {
  bad_json: 400,
  bad_value: 400,
  unknown_op: 400,
  bad_file: 400,
  sha_mismatch: 400,
  too_large: 413,
  unauthorized: 401,
  origin: 403,
  evidence_conflict: 409,
  busy: 409,
  drive_file_conflict: 409,
  store_not_ready: 409,
  category_not_usable: 409,
  employee_not_active: 409,
  // 段階 3
  not_found: 404,
  version_conflict: 409,
  stale_version: 409,
  in_review: 409,
  already_checked: 409,
  closed: 409,
  reimburse_off: 409,
  reimburse_folder_not_ready: 409,
  not_allowed: 409,
  approver_not_allowed: 409,
  approval_incomplete: 409,
  amount_differs: 409,
  no_rate: 409,
  no_route: 409,
  not_live: 409,
  store_not_usable: 409,
  version_gap: 409,
  drive_unavailable: 503
};
function postgrestDb({ fetch, url, key }) {
  const h = { apikey: key, authorization: "Bearer " + key, "content-type": "application/json" };
  return {
    async rpc(name, p) {
      if (!/^(invoice|wr_ftm)_[a-z_]+$/.test(name)) throw new Error("bad_rpc");
      const r = await fetch(`${url}/rest/v1/rpc/${name}`, { method: "POST", headers: h, body: JSON.stringify({ p: p ?? {} }) });
      const t = await r.text();
      if (!r.ok) {
        let error;
        try {
          error = JSON.parse(t);
        } catch {
        }
        const e = new Error(String(error?.message || t).slice(0, 200));
        e.code = error?.code;
        e.status = r.status;
        throw e;
      }
      return t ? JSON.parse(t) : null;
    }
  };
}
var hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
var sha256Hex = async (bytes) => hex(await crypto.subtle.digest("SHA-256", bytes));
function sameHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== 64 || b.length !== 64) return false;
  let d = 0;
  for (let i = 0; i < 64; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
function looksLike(mime, b) {
  if (mime === "application/pdf") return b.length > 4 && b[0] === 37 && b[1] === 80 && b[2] === 68 && b[3] === 70;
  if (mime === "image/jpeg") return b.length > 3 && b[0] === 255 && b[1] === 216 && b[2] === 255;
  if (mime === "image/png") return b.length > 8 && b[0] === 137 && b[1] === 80 && b[2] === 78 && b[3] === 71;
  return false;
}
function fromBase64(s) {
  if (typeof s !== "string" || !s.length || s.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return null;
  const bin = atob(s), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
var approvalAt = (v) => {
  if (typeof v !== "string" || v.length > 40 || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/.test(v)) return v;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(Math.floor(t / 1e3) * 1e3).toISOString().replace(".000Z", "Z") : v;
};
var safeName = (v) => String(v == null ? "" : v).replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, "_").replace(/\s+/g, " ").trim().slice(0, 80) || "_";
var safeErr = (e) => String(e && (e.code || e.message) || e || "error").replace(/(key|token|secret|bearer)[^\s]*/gi, "$1:***").slice(0, 200);
var hstDate = (ms) => new Date(ms - 10 * 36e5).toISOString().slice(0, 10);
function createHandler(deps) {
  const env = deps.env;
  const fetch = deps.fetch || globalThis.fetch.bind(globalThis);
  const db = deps.db || postgrestDb({ fetch, url: env("SUPABASE_URL"), key: env("SUPABASE_SERVICE_ROLE_KEY") });
  const now = deps.now || (() => Date.now());
  async function driveToken() {
    let c = { clientId: env("GOOGLE_OAUTH_CLIENT_ID"), clientSecret: env("GOOGLE_OAUTH_CLIENT_SECRET"), refreshToken: env("GOOGLE_OAUTH_REFRESH_TOKEN") };
    if (!c.clientId || !c.clientSecret || !c.refreshToken) {
      let saved = null;
      try {
        saved = await db.rpc("invoice_drive_credentials", {});
      } catch {
        saved = null;
      }
      c = saved ? { clientId: saved.client_id, clientSecret: saved.client_secret, refreshToken: saved.refresh_token } : {};
    }
    return googleAccessToken({ fetch, ...c });
  }
  const drive = deps.drive || createDrive({ fetch, getToken: driveToken });
  async function keyOk(req) {
    const auth = req.headers.get("authorization") || "";
    if (!auth.startsWith("Bearer ")) return false;
    const given = auth.slice(7);
    if (given.length < 32 || given.length > 512) return false;
    const stored = await db.rpc("invoice_ftm_key", {});
    if (!stored || stored.enabled !== true || !/^[0-9a-f]{64}$/.test(stored.sha256 || "")) return false;
    return sameHex(await sha256Hex(new TextEncoder().encode(given)), stored.sha256);
  }
  const STATE_REASONS = { outside_store_folders: [
    "\u539F\u672C\u304C\u5E97\u8217\u306E\u30D5\u30A9\u30EB\u30C0\u306E\u5916\u306B\u3042\u308A\u307E\u3059\uFF08Funergy\uFF0B \u3067\u5E97\u8217\u306E\u30D5\u30A9\u30EB\u30C0\u306B\u623B\u3059\u307E\u3067\u6B62\u307E\u308A\u307E\u3059\uFF09",
    "The original is outside the store folders (held until it is put back in them at Funergy\uFF0B)"
  ] };
  const label = (code) => {
    const r = REASONS[code] || STATE_REASONS[code];
    return { code, ja: r ? r[0] : code, en: r ? r[1] : code };
  };
  async function status(ids) {
    const rows = await db.rpc("invoice_ftm_status", { evidence_ids: ids });
    return rows.map((r) => r.reasons ? { ...r, reasons: r.reasons.map(label) } : r);
  }
  async function folderFor(b) {
    if (b.folder_id) {
      const g = await drive.get(b.folder_id);
      if (g.status >= 500 || g.limited) {
        const e = new Error("drive_unavailable");
        e.retry = true;
        throw e;
      }
      const f = g.file;
      if (f && !f.trashed && String(f.mimeType || "").includes("folder") && (f.parents || []).includes(b.root_folder_id)) return b.folder_id;
    }
    const found = await drive.findFolders(b.root_folder_id, FOLDER_NAME);
    const id = found.length ? found[0].id : (await drive.createFolder(b.root_folder_id, FOLDER_NAME)).id;
    const r = await db.rpc("invoice_ftm_folder", {
      store_id: b.store_id,
      folder_id: id,
      parent_id: b.root_folder_id,
      name: FOLDER_NAME,
      created: !found.length,
      replaces: b.folder_id || null
    });
    if (!r || typeof r.folder_id !== "string" || !r.folder_id) throw new Error("folder_not_recorded");
    return r.folder_id;
  }
  async function pinned(driveId, sha) {
    const g = await drive.get(driveId, { appProperties: true });
    if (g.status >= 500 || g.limited) {
      const e = new Error("drive_unavailable");
      e.retry = true;
      throw e;
    }
    if (g.status === 404) return null;
    if (g.status === 403) throw new Error("drive_file_conflict");
    if (g.status !== 200 || !g.file) {
      const e = new Error("drive_unavailable");
      e.retry = true;
      throw e;
    }
    if (g.file.trashed || !g.file.appProperties || g.file.appProperties.ftm_sha256 !== sha) throw new Error("drive_file_conflict");
    return g.file;
  }
  async function receiptPut(body) {
    const id = body.evidence_id, files = body.files;
    if (typeof id !== "string" || !EV.test(id)) throw new Error("bad_value");
    if (typeof body.emp_id !== "string" || !body.emp_id || body.emp_id.length > 64) throw new Error("bad_value");
    if (typeof body.store_id !== "string" || !body.store_id || typeof body.category_id !== "string" || !body.category_id) throw new Error("bad_value");
    if (body.purpose != null && (typeof body.purpose !== "string" || body.purpose.length > 200)) throw new Error("bad_value");
    if (body.amount_cents != null && !(Number.isInteger(body.amount_cents) && body.amount_cents >= 0 && body.amount_cents <= 1e8)) throw new Error("bad_value");
    if (!Array.isArray(files) || files.length !== 1) throw new Error("bad_file");
    const file = files[0] || {};
    const mime = String(file.mime || "").toLowerCase();
    if (!EXT[mime] || typeof file.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(file.sha256)) throw new Error("bad_file");
    if (typeof file.base64 !== "string" || file.base64.length > Math.ceil(MAX_FILE_BYTES / 3) * 4) throw new Error("too_large");
    const bytes = fromBase64(file.base64);
    if (!bytes || !bytes.length) throw new Error("bad_file");
    if (bytes.length > MAX_FILE_BYTES) throw new Error("too_large");
    if (!looksLike(mime, bytes)) throw new Error("bad_file");
    const sha = await sha256Hex(bytes);
    if (sha !== file.sha256) throw new Error("sha_mismatch");
    const bodyHash = await sha256Hex(new TextEncoder().encode(JSON.stringify([
      id,
      body.emp_id,
      body.store_id,
      body.category_id,
      body.purpose || "",
      body.amount_cents ?? null,
      sha,
      mime
    ])));
    const b = await db.rpc("invoice_ftm_receipt_begin", {
      evidence_id: id,
      emp_id: body.emp_id,
      store_id: body.store_id,
      category_id: body.category_id,
      purpose: body.purpose || null,
      amount_cents: body.amount_cents ?? null,
      file_name: typeof file.name === "string" ? file.name.slice(0, 200) : null,
      mime_type: mime,
      size: bytes.length,
      sha256: sha,
      body_hash: bodyHash
    });
    if (b.state === "received") return (await status([id]))[0];
    let saved, pin = b.drive_id || null;
    try {
      if (pin) saved = await pinned(pin, sha);
      if (!saved) {
        const folder = await folderFor(b);
        if (!pin) pin = (await db.rpc("invoice_ftm_receipt_pin", { evidence_id: id, lease: b.lease, drive_id: await drive.generateId(), folder_id: folder })).drive_id;
        try {
          const name = b.receipt && receiptName({ ...receiptFields(b.receipt), ext: EXT[mime] }) || `FTM_${hstDate(now())}_${id}.${EXT[mime]}`;
          saved = await drive.upload({
            id: pin,
            parentId: folder,
            name,
            mime,
            bytes,
            appProperties: { ftm_evidence: id, ftm_sha256: sha }
          });
        } catch (e) {
          saved = await pinned(pin, sha);
          if (!saved) throw e;
        }
      }
    } catch (e) {
      await db.rpc("invoice_ftm_receipt_fail", { evidence_id: id, lease: b.lease, error: safeErr(e) }).catch(() => null);
      if (e && e.message === "drive_file_conflict") throw e;
      const x = new Error("drive_unavailable");
      x.retry = true;
      throw x;
    }
    try {
      await db.rpc("invoice_ftm_receipt_done", {
        evidence_id: id,
        lease: b.lease,
        drive_file_id: saved.id,
        name: saved.name,
        mime_type: saved.mimeType || mime,
        size: saved.size != null ? Number(saved.size) : bytes.length,
        created_time: saved.createdTime || null,
        modified_time: saved.modifiedTime || null,
        md5: saved.md5Checksum || null,
        parents: saved.parents || []
      });
    } catch (e) {
      await db.rpc("invoice_ftm_receipt_fail", { evidence_id: id, lease: b.lease, error: "record:" + safeErr(e) }).catch(() => null);
      throw e;
    }
    return (await status([id]))[0];
  }
  async function saveExpenseFiles(b, id, version, files) {
    const g = await drive.get(b.folder_id);
    if (g.status >= 500 || g.limited) {
      const e = new Error("drive_unavailable");
      e.retry = true;
      throw e;
    }
    if (!g.file || g.file.trashed || !String(g.file.mimeType || "").includes("folder")) throw new Error("reimburse_folder_not_ready");
    const person = safeName(b.person);
    const amount = b.amount_cents != null ? (Number(b.amount_cents) / 100).toFixed(2) : null;
    const pins = b.pins && typeof b.pins === "object" ? b.pins : {};
    let mf = null;
    const monthFolder = async () => {
      if (mf) return mf;
      const pf = (await drive.findFolders(b.folder_id, person))[0] || await drive.createFolder(b.folder_id, person);
      mf = (await drive.findFolders(pf.id, b.ym))[0] || await drive.createFolder(pf.id, b.ym);
      return mf;
    };
    const out = [];
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      let pin = typeof pins[f.sha256] === "string" ? pins[f.sha256] : null;
      let d = pin ? await pinned(pin, f.sha256) : null;
      if (!d) {
        const folder = await monthFolder();
        if (!pin) pin = (await db.rpc("wr_ftm_pin", { request_id: id, lease: b.lease, version, sha256: f.sha256, drive_id: await drive.generateId() })).drive_id;
        const name = [person, b.used_on, safeName(b.store_label), ...amount ? [amount] : [], id].join("_") + (Number(version) > 1 ? "_v" + Number(version) : "") + (files.length > 1 ? "_" + (i + 1) : "") + "." + EXT[f.mime];
        try {
          d = await drive.upload({
            id: pin,
            parentId: folder.id,
            name,
            mime: f.mime,
            bytes: f.bytes,
            appProperties: { ftm_request: id, ftm_version: String(version), ftm_sha256: f.sha256, qb: "excluded" }
          });
        } catch (e) {
          d = await pinned(pin, f.sha256);
          if (!d) throw e;
        }
      }
      out.push({ sha256: f.sha256, drive_file_id: d.id, name: d.name, mime: d.mimeType || f.mime, folder_id: d.parents && d.parents[0] || mf && mf.id || null });
    }
    return out;
  }
  async function expenseApproved(body) {
    const id = body.request_id;
    if (typeof id !== "string" || !RQ.test(id)) throw new Error("bad_value");
    const files = [];
    if (body.files !== void 0) {
      if (!Array.isArray(body.files) || body.files.length > MAX_FILES) throw new Error("bad_file");
      let total = 0;
      for (const file of body.files) {
        const mime = String(file && file.mime || "").toLowerCase();
        if (!EXT[mime] || typeof file.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(file.sha256)) throw new Error("bad_file");
        if (typeof file.base64 !== "string" || file.base64.length > Math.ceil(MAX_FILE_BYTES / 3) * 4) throw new Error("too_large");
        const bytes = fromBase64(file.base64);
        if (!bytes || !bytes.length) throw new Error("bad_file");
        total += bytes.length;
        if (bytes.length > MAX_FILE_BYTES || total > MAX_FILE_BYTES) throw new Error("too_large");
        if (!looksLike(mime, bytes)) throw new Error("bad_file");
        const digest = await sha256Hex(bytes);
        if (digest !== file.sha256) throw new Error("sha_mismatch");
        files.push({ sha256: digest, mime, size: bytes.length, bytes });
      }
    }
    const ap = body.approvals !== void 0 ? body.approvals : [{ emp_id: body.approver_emp_id, at: body.approved_at }];
    const fields = {
      request_id: id,
      version: body.version,
      kind: body.kind,
      emp_id: body.emp_id,
      store_id: body.store_id,
      used_on: body.used_on,
      approvals: Array.isArray(ap) ? ap.map((a) => ({ emp_id: a && a.emp_id, at: approvalAt(a && a.at) })) : ap,
      files: files.map((f) => ({ sha256: f.sha256, mime: f.mime, size: f.size }))
    };
    for (const k of ["amount_cents", "memo", "category_id", "vendor", "purpose", "one_way_miles", "round_trip", "mileage_purpose", "origin", "destination"]) {
      if (body[k] !== void 0) fields[k] = body[k];
    }
    const bodyHash = await sha256Hex(new TextEncoder().encode(JSON.stringify(fields)));
    const b = await db.rpc("wr_ftm_begin", { ...fields, body_hash: bodyHash });
    if (!b || b.state !== "save") return b;
    let saved;
    try {
      saved = files.length ? await saveExpenseFiles(b, id, body.version, files) : [];
    } catch (e) {
      await db.rpc("wr_ftm_fail", { request_id: id, lease: b.lease, error: safeErr(e) }).catch(() => null);
      if (e && (e.message === "reimburse_folder_not_ready" || e.message === "drive_file_conflict")) throw e;
      const x = new Error("drive_unavailable");
      x.retry = true;
      throw x;
    }
    try {
      return await db.rpc("wr_ftm_done", { request_id: id, lease: b.lease, files: saved });
    } catch (e) {
      await db.rpc("wr_ftm_fail", { request_id: id, lease: b.lease, error: "record:" + (e && ERR[e.message] ? e.message : safeErr(e)) }).catch(() => null);
      throw e;
    }
  }
  const OPS = {
    config: async (b) => {
      const emp = typeof b.emp_id === "string" ? b.emp_id : null;
      const out = await db.rpc("invoice_ftm_config", { emp_id: emp });
      let expense = null;
      try {
        expense = await db.rpc("wr_ftm_config", { emp_id: emp });
      } catch (e) {
        console.error("ftm-expense config", safeErr(e));
      }
      return { ...out, expense };
    },
    receipt_put: receiptPut,
    expense_approved: expenseApproved,
    expense_withdraw: (b) => {
      if (typeof b.request_id !== "string" || !RQ.test(b.request_id)) throw new Error("bad_value");
      return db.rpc("wr_ftm_withdraw", { request_id: b.request_id, version: b.version, reason: b.reason });
    },
    status: async (b) => {
      const out = {};
      if (b.evidence_ids !== void 0 || b.request_ids === void 0) {
        if (!Array.isArray(b.evidence_ids) || b.evidence_ids.length > 100 || b.evidence_ids.some((x) => typeof x !== "string" || !EV.test(x))) throw new Error("bad_value");
        out.receipts = await status(b.evidence_ids);
      }
      if (b.request_ids !== void 0) {
        if (!Array.isArray(b.request_ids) || b.request_ids.length > 100 || b.request_ids.some((x) => typeof x !== "string" || !RQ.test(x))) throw new Error("bad_value");
        out.expenses = await db.rpc("wr_ftm_status", { request_ids: b.request_ids });
      }
      return out;
    }
  };
  return async function handle(req) {
    const json = (v, s = 200) => new Response(JSON.stringify(v), { status: s, headers: { "content-type": "application/json" } });
    if (req.headers.get("origin")) return json({ error: "origin" }, 403);
    if (req.method !== "POST") return json({ error: "method" }, 405);
    const len = Number(req.headers.get("content-length") || 0);
    if (len > MAX_BODY_CHARS) return json({ error: "too_large" }, 413);
    try {
      if (!await keyOk(req)) return json({ error: "unauthorized" }, 401);
    } catch (e) {
      console.error("ftm-expense key", safeErr(e));
      return json({ error: "unavailable", retry: true }, 503);
    }
    let body;
    try {
      const t = await req.text();
      if (t.length > MAX_BODY_CHARS) return json({ error: "too_large" }, 413);
      body = JSON.parse(t || "{}");
    } catch {
      return json({ error: "bad_json" }, 400);
    }
    const op = OPS[body && body.op];
    if (!op) return json({ error: "unknown_op" }, 400);
    try {
      return json(await op(body));
    } catch (e) {
      const code = String(e && e.message || "error").split(/[\s:]/)[0];
      const st = ERR[code] || 500;
      if (st === 500) console.error("ftm-expense", body.op, safeErr(e));
      return json({ error: st === 500 ? "error" : code, ...st === 409 && code === "busy" || st >= 500 ? { retry: true } : {} }, st);
    }
  };
}

// supabase/functions/ftm-expense/index.ts
Deno.serve(createHandler({ env: (key) => Deno.env.get(key) }));
