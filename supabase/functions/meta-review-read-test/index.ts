import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Content-Type": "application/json",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });
const clean = (value: unknown, max = 4096) => typeof value === "string" ? value.trim().slice(0, max) : "";

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers });
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!supabaseUrl || !anonKey || !serviceKey) return json({ error: "service_not_configured" }, 503);

  const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
  const authorization = request.headers.get("Authorization") || "";
  const bearer = authorization.replace(/^Bearer\s+/i, "").trim();
  const internalSecret = clean(Deno.env.get("META_REVIEW_INTERNAL_SECRET"));
  const suppliedInternalSecret = clean(request.headers.get("x-meta-review-secret"));
  const serviceInvocation = bearer === serviceKey || (
    internalSecret.length >= 32 && suppliedInternalSecret === internalSecret
  );
  let auditUserId: string | null = null;
  let profile: { role: string; organization_id: string; active: boolean } | null = null;

  if (serviceInvocation) {
    // Allows the scheduled operational monitor to perform the same read-only
    // validation without borrowing a staff browser session. The service key is
    // already verified by the Supabase gateway and never leaves the server.
    const { data: officialInstagram } = await admin.from("channel_accounts")
      .select("organization_id").eq("channel", "instagram").eq("status", "connected")
      .eq("settings->>username", "viagemperfeitatrip").order("updated_at", { ascending: false })
      .limit(1).maybeSingle();
    if (officialInstagram?.organization_id) {
      profile = { role: "administrador", organization_id: officialInstagram.organization_id, active: true };
    }
  } else {
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false },
    });
    const { data: authData } = await userClient.auth.getUser();
    if (!authData.user) return json({ error: "authentication_required" }, 401);
    auditUserId = authData.user.id;
    const { data: userProfile } = await admin.from("profiles").select("role,organization_id,active")
      .eq("id", authData.user.id).maybeSingle();
    profile = userProfile;
  }
  if (!profile?.active || !["administrador", "gestor"].includes(profile.role)) return json({ error: "forbidden" }, 403);

  const checkedAt = new Date().toISOString();
  const result: Record<string, unknown> = { ok: true, checkedAt, readOnly: true };

  const { data: instagram } = await admin.from("channel_accounts")
    .select("id,external_account_id,credential_secret_name,settings")
    .eq("organization_id", profile.organization_id).eq("channel", "instagram").eq("status", "connected")
    .order("updated_at", { ascending: false }).limit(1).maybeSingle();

  if (instagram?.credential_secret_name) {
    const { data: vaultToken } = await admin.rpc("get_instagram_access_token", {
      target_secret_name: instagram.credential_secret_name,
    });
    const token = clean(vaultToken);
    const accountId = clean(instagram.settings?.graph_account_id || instagram.external_account_id, 180);
    if (token && accountId) {
      const mediaUrl = new URL(`https://graph.instagram.com/v25.0/${encodeURIComponent(accountId)}/media`);
      mediaUrl.searchParams.set("fields", "id,permalink");
      mediaUrl.searchParams.set("limit", "1");
      const mediaResponse = await fetch(mediaUrl, { headers: { Authorization: `Bearer ${token}` } });
      const mediaBody = await mediaResponse.json().catch(() => ({}));
      const mediaId = clean(mediaBody?.data?.[0]?.id, 180);
      const mediaPermalink = clean(mediaBody?.data?.[0]?.permalink, 1024);
      let commentsStatus: number | null = null;
      let commentsCount = 0;
      let legacyCommentsStatus: number | null = null;
      let legacyCommentsCount = 0;
      let legacyCommentsError: { code: string | null; type: string | null; message: string | null } | null = null;
      if (mediaResponse.ok && mediaId) {
        const commentsUrl = new URL(`https://graph.instagram.com/v25.0/${encodeURIComponent(mediaId)}/comments`);
        commentsUrl.searchParams.set("fields", "id");
        commentsUrl.searchParams.set("limit", "1");
        const commentsResponse = await fetch(commentsUrl, { headers: { Authorization: `Bearer ${token}` } });
        const commentsBody = await commentsResponse.json().catch(() => ({}));
        commentsStatus = commentsResponse.status;
        commentsCount = Array.isArray(commentsBody?.data) ? commentsBody.data.length : 0;

        // The Meta test dashboard currently tracks both the Instagram Login
        // permission and the legacy Graph permission. This second read-only
        // request lets Meta attribute the required instagram_manage_comments
        // call without publishing, replying to or deleting any comment.
        const { data: legacyMessenger } = await admin.from("channel_accounts")
          .select("external_account_id,credential_secret_name")
          .eq("organization_id", profile.organization_id).eq("channel", "messenger")
          .eq("status", "connected").order("updated_at", { ascending: false }).limit(1).maybeSingle();
        let legacyToken = clean(Deno.env.get("META_FACEBOOK_PAGE_ACCESS_TOKEN"));
        if (legacyMessenger?.credential_secret_name) {
          const { data: vaultLegacyToken } = await admin.rpc("get_facebook_access_token", {
            target_secret_name: legacyMessenger.credential_secret_name,
          });
          legacyToken = clean(vaultLegacyToken) || legacyToken;
        }
        if (legacyToken && legacyMessenger?.external_account_id) {
          const pageUrl = new URL(`https://graph.facebook.com/v25.0/${encodeURIComponent(legacyMessenger.external_account_id)}`);
          pageUrl.searchParams.set("fields", "instagram_business_account");
          const pageResponse = await fetch(pageUrl, { headers: { Authorization: `Bearer ${legacyToken}` } });
          const pageBody = await pageResponse.json().catch(() => ({}));
          const legacyInstagramId = clean(pageBody?.instagram_business_account?.id, 180)
            || clean(Deno.env.get("META_INSTAGRAM_LEGACY_ACCOUNT_ID"), 180)
            || "17841402163210508";
          if (legacyInstagramId) {
            const legacyMediaUrl = new URL(`https://graph.facebook.com/v25.0/${encodeURIComponent(legacyInstagramId)}/media`);
            legacyMediaUrl.searchParams.set("fields", "id,permalink");
            legacyMediaUrl.searchParams.set("limit", "25");
            const legacyMediaResponse = await fetch(legacyMediaUrl, { headers: { Authorization: `Bearer ${legacyToken}` } });
            const legacyMediaBody = await legacyMediaResponse.json().catch(() => ({}));
            const legacyMedia = Array.isArray(legacyMediaBody?.data)
              ? legacyMediaBody.data.find((item: { permalink?: string }) => clean(item?.permalink, 1024) === mediaPermalink)
                || legacyMediaBody.data[0]
              : null;
            const legacyMediaId = clean(legacyMedia?.id, 180);
            if (legacyMediaResponse.ok && legacyMediaId) {
              const legacyCommentsUrl = new URL(`https://graph.facebook.com/v25.0/${encodeURIComponent(legacyMediaId)}/comments`);
              legacyCommentsUrl.searchParams.set("fields", "id");
              legacyCommentsUrl.searchParams.set("limit", "1");
              const legacyCommentsResponse = await fetch(legacyCommentsUrl, {
                headers: { Authorization: `Bearer ${legacyToken}` },
              });
              const legacyCommentsBody = await legacyCommentsResponse.json().catch(() => ({}));
              legacyCommentsStatus = legacyCommentsResponse.status;
              legacyCommentsCount = Array.isArray(legacyCommentsBody?.data) ? legacyCommentsBody.data.length : 0;
              if (!legacyCommentsResponse.ok) legacyCommentsError = {
                code: clean(String(legacyCommentsBody?.error?.code ?? ""), 32) || null,
                type: clean(legacyCommentsBody?.error?.type, 80) || null,
                message: clean(legacyCommentsBody?.error?.message, 240) || null,
              };
            } else {
              legacyCommentsStatus = legacyMediaResponse.status;
              legacyCommentsError = {
                code: clean(String(legacyMediaBody?.error?.code ?? ""), 32) || null,
                type: clean(legacyMediaBody?.error?.type, 80) || null,
                message: clean(legacyMediaBody?.error?.message, 240) || null,
              };
            }
          } else {
            legacyCommentsStatus = pageResponse.status;
            legacyCommentsError = {
              code: clean(String(pageBody?.error?.code ?? ""), 32) || null,
              type: clean(pageBody?.error?.type, 80) || null,
              message: clean(pageBody?.error?.message, 240) || null,
            };
          }
        }
      }
      result.instagram = {
        account: instagram.settings?.username || "viagemperfeitatrip",
        mediaStatus: mediaResponse.status,
        mediaFound: Boolean(mediaId),
        mediaPermalink: mediaPermalink || null,
        commentsStatus,
        commentsCount,
        legacyCommentsStatus,
        legacyCommentsCount,
        legacyCommentsError,
        permissionCallCompleted: mediaResponse.ok && commentsStatus === 200,
        legacyPermissionCallCompleted: legacyCommentsStatus === 200,
      };
    } else result.instagram = { error: "credential_or_account_missing" };
  } else result.instagram = { error: "connected_account_missing" };

  const { data: messenger } = await admin.from("channel_accounts")
    .select("id,external_account_id,credential_secret_name")
    .eq("organization_id", profile.organization_id).eq("channel", "messenger").eq("status", "connected")
    .order("updated_at", { ascending: false }).limit(1).maybeSingle();
  if (messenger?.external_account_id) {
    let token = clean(Deno.env.get("META_FACEBOOK_PAGE_ACCESS_TOKEN"));
    if (messenger.credential_secret_name) {
      const { data: vaultToken } = await admin.rpc("get_facebook_access_token", {
        target_secret_name: messenger.credential_secret_name,
      });
      token = clean(vaultToken) || token;
    }
    if (token) {
      const conversationsUrl = new URL(`https://graph.facebook.com/v25.0/${encodeURIComponent(messenger.external_account_id)}/conversations`);
      conversationsUrl.searchParams.set("fields", "id");
      conversationsUrl.searchParams.set("limit", "1");
      const conversationsResponse = await fetch(conversationsUrl, { headers: { Authorization: `Bearer ${token}` } });
      const conversationsBody = await conversationsResponse.json().catch(() => ({}));
      result.messenger = {
        status: conversationsResponse.status,
        conversationsFound: Array.isArray(conversationsBody?.data) ? conversationsBody.data.length : 0,
        permissionCallCompleted: conversationsResponse.ok,
      };
    } else result.messenger = { error: "credential_missing" };
  } else result.messenger = { error: "connected_account_missing" };

  await admin.from("audit_logs").insert({
    organization_id: profile.organization_id,
    user_id: auditUserId,
    action: "meta_review_read_test",
    entity_type: "integration",
    after_data: result,
  });

  const instagramOk = (result.instagram as { permissionCallCompleted?: boolean })?.permissionCallCompleted === true;
  const messengerOk = (result.messenger as { permissionCallCompleted?: boolean })?.permissionCallCompleted === true;
  result.ok = instagramOk && messengerOk;
  return json(result, result.ok ? 200 : 502);
});
