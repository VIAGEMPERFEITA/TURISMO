"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bot,
  CheckCheck,
  Circle,
  Clock3,
  FileText,
  Filter,
  MessageCircle,
  RefreshCw,
  Search,
  Send,
  Tag,
  UserRoundCheck,
  Users,
  Volume2,
  VolumeX,
} from "lucide-react";
import { getSupabaseBrowserClient } from "../lib/supabase-client";
type Conversation = {
  id: string;
  channel: "whatsapp" | "instagram" | "facebook";
  status: string;
  control_mode: string;
  priority: string;
  assigned_to: string | null;
  queue_id: string | null;
  last_message_at: string | null;
  last_customer_message_at: string | null;
  first_response_at: string | null;
  unread_count: number;
  ai_handoff_summary: string | null;
  contact_wa_id: string | null;
  external_thread_id: string | null;
  lead: {
    id: string;
    name: string;
    phone: string;
    email: string | null;
    city: string | null;
    state: string | null;
    source: string | null;
    status: string | null;
    qualification_data: Record<string, unknown> | null;
  } | null;
  assignee: { full_name: string } | null;
  queue: { name: string } | null;
};
type Message = {
  id: string;
  direction: string;
  author_type: string;
  body: string | null;
  sent_at: string;
  delivery_status: string | null;
  error_message: string | null;
};
type Profile = { id: string; full_name: string; role: string };
type LeadNote = {
  id: string;
  content: string;
  created_at: string;
  author: { full_name: string } | null;
};
const labels: Record<string, string> = {
  ia_ativa: "IA ativa",
  aguardando_equipe: "Aguardando equipe",
  humano_ativo: "Humano ativo",
  aguardando_cliente: "Aguardando cliente",
  retorno_ia: "Retorno à IA",
  encerrada: "Encerrada",
  aberta: "Aberta",
};
const channelLabels: Record<Conversation["channel"], string> = {
  whatsapp: "WhatsApp",
  instagram: "Instagram",
  facebook: "Messenger",
};
const when = (value: string | null) =>
  value
    ? new Date(value).toLocaleString("pt-BR", {
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";
const textValue = (value: unknown) =>
  typeof value === "string" && value.trim() ? value.trim() : null;
const slaMinutes = (value: string | null) =>
  value
    ? Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 60000))
    : 0;
export function WhatsAppInbox() {
  const activeMessagesRequest = useRef<string | null>(null);
  const messagesViewport = useRef<HTMLDivElement | null>(null);
  const notificationAudioContext = useRef<AudioContext | null>(null);
  const incomingAlertTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const soundEnabledRef = useRef(true);
  const [conversations, setConversations] = useState<Conversation[]>([]),
    [messages, setMessages] = useState<Message[]>([]),
    [profiles, setProfiles] = useState<Profile[]>([]),
    [notes, setNotes] = useState<LeadNote[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null),
    [query, setQuery] = useState(""),
    [statusFilter, setStatusFilter] = useState("todos"),
    [draft, setDraft] = useState(""),
    [noteDraft, setNoteDraft] = useState(""),
    [notice, setNotice] = useState(""),
    [incomingAlert, setIncomingAlert] = useState(""),
    [soundEnabled, setSoundEnabled] = useState(true),
    [loading, setLoading] = useState(true),
    [actionPending, setActionPending] = useState<string | null>(null),
    [sending, setSending] = useState(false),
    [savingNote, setSavingNote] = useState(false);
  const ensureNotificationAudio = useCallback(async () => {
    if (typeof window === "undefined") return null;
    const AudioContextClass = window.AudioContext;
    if (!AudioContextClass) return null;
    const context =
      notificationAudioContext.current || new AudioContextClass();
    notificationAudioContext.current = context;
    if (context.state === "suspended") await context.resume().catch(() => {});
    return context;
  }, []);
  const playNotificationSound = useCallback(async () => {
    if (!soundEnabledRef.current) return;
    const context = await ensureNotificationAudio();
    if (!context || context.state !== "running") return;
    const now = context.currentTime;
    [0, 0.16].forEach((delay, index) => {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(index ? 880 : 660, now + delay);
      gain.gain.setValueAtTime(0.0001, now + delay);
      gain.gain.exponentialRampToValueAtTime(0.16, now + delay + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + 0.13);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(now + delay);
      oscillator.stop(now + delay + 0.14);
    });
  }, [ensureNotificationAudio]);
  const announceIncomingMessage = useCallback(() => {
    setIncomingAlert("Nova mensagem recebida.");
    if (incomingAlertTimer.current) clearTimeout(incomingAlertTimer.current);
    incomingAlertTimer.current = setTimeout(() => setIncomingAlert(""), 5000);
    void playNotificationSound();
  }, [playNotificationSound]);
  const selected = conversations.find((item) => item.id === selectedId) || null;
  const loadConversations = useCallback(async () => {
    const client = getSupabaseBrowserClient();
    if (!client) {
      setLoading(false);
      setNotice("A conexão segura com o CRM não foi inicializada.");
      return;
    }
    const { data, error } = await client
      .from("conversations")
      .select(
        "id,channel,status,control_mode,priority,assigned_to,queue_id,last_message_at,last_customer_message_at,first_response_at,unread_count,ai_handoff_summary,contact_wa_id,external_thread_id,lead:leads!conversations_lead_id_fkey(id,name,phone,email,city,state,source,status,qualification_data),assignee:profiles!conversations_assigned_to_fkey(full_name),queue:inbox_queues!conversations_queue_id_fkey(name)",
      )
      .in("channel", ["whatsapp", "instagram", "facebook"])
      .neq("status", "encerrada")
      .order("last_message_at", { ascending: false, nullsFirst: false })
      .limit(200);
    setLoading(false);
    if (error) {
      setNotice(`Não foi possível carregar as conversas: ${error.message}`);
      return;
    }
    setNotice("");
    const rows = (data || []) as unknown as Conversation[];
    setConversations(rows);
    setSelectedId((current) =>
      current && rows.some((row) => row.id === current)
        ? current
        : rows[0]?.id || null,
    );
  }, []);
  const loadMessages = useCallback(async (id: string) => {
    const client = getSupabaseBrowserClient();
    if (!client) return;
    activeMessagesRequest.current = id;
    const { data, error } = await client
      .from("messages")
      .select(
        "id,direction,author_type,body,sent_at,delivery_status,error_message",
      )
      .eq("conversation_id", id)
      .order("sent_at", { ascending: true })
      .limit(500);
    // A troca rápida de conversa pode fazer uma consulta anterior terminar por
    // último. Nunca deixe essa resposta atrasada substituir o canal selecionado.
    if (activeMessagesRequest.current !== id) return;
    if (error)
      setNotice("Não foi possível carregar o histórico desta conversa.");
    else setMessages((data || []) as Message[]);
  }, []);
  const loadNotes = useCallback(async (leadId: string) => {
    const client = getSupabaseBrowserClient();
    if (!client) return;
    const { data } = await client
      .from("lead_notes")
      .select(
        "id,content,created_at,author:profiles!lead_notes_author_id_fkey(full_name)",
      )
      .eq("lead_id", leadId)
      .order("created_at", { ascending: false })
      .limit(20);
    setNotes((data || []) as unknown as LeadNote[]);
  }, []);
  useEffect(() => {
    const storedPreference = window.localStorage.getItem("vp-inbox-sound");
    const enabled = storedPreference !== "off";
    soundEnabledRef.current = enabled;
    setSoundEnabled(enabled);
    const unlockAudio = () => {
      if (soundEnabledRef.current) void ensureNotificationAudio();
    };
    window.addEventListener("pointerdown", unlockAudio, { once: true });
    window.addEventListener("keydown", unlockAudio, { once: true });
    return () => {
      window.removeEventListener("pointerdown", unlockAudio);
      window.removeEventListener("keydown", unlockAudio);
      if (incomingAlertTimer.current) clearTimeout(incomingAlertTimer.current);
      notificationAudioContext.current?.close().catch(() => {});
    };
  }, [ensureNotificationAudio]);
  useEffect(() => {
    const client = getSupabaseBrowserClient();
    if (!client) return;
    loadConversations();
    client
      .from("profiles")
      .select("id,full_name,role")
      .eq("active", true)
      .neq("role", "visualizador")
      .order("full_name")
      .then(({ data }) => setProfiles((data || []) as Profile[]));
    client.rpc("set_agent_presence", {
      target_status: "online",
      accept_automatic: true,
      target_capacity: 8,
    });
    return () => {
      client.rpc("set_agent_presence", {
        target_status: "offline",
        accept_automatic: false,
        target_capacity: 8,
      });
    };
  }, [loadConversations]);
  useEffect(() => {
    if (selectedId) {
      setMessages([]);
      loadMessages(selectedId);
      const client = getSupabaseBrowserClient();
      client
        ?.rpc("mark_conversation_read", { target_conversation_id: selectedId })
        .then(() =>
          setConversations((rows) =>
            rows.map((row) =>
              row.id === selectedId ? { ...row, unread_count: 0 } : row,
            ),
          ),
        );
    } else {
      activeMessagesRequest.current = null;
      setMessages([]);
    }
  }, [selectedId, loadMessages]);
  useEffect(() => {
    if (selected?.lead?.id) loadNotes(selected.lead.id);
    else setNotes([]);
  }, [selected?.lead?.id, loadNotes]);
  useEffect(() => {
    const viewport = messagesViewport.current;
    if (!viewport || !messages.length) return;
    requestAnimationFrame(() => {
      viewport.scrollTop = viewport.scrollHeight;
    });
  }, [selectedId, messages.length]);
  useEffect(() => {
    const client = getSupabaseBrowserClient();
    if (!client) return;
    const channel = client
      .channel("vp-whatsapp-inbox")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "conversations" },
        () => loadConversations(),
      )
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "messages" },
        (payload) => {
          const row = payload.new as {
            conversation_id?: string;
            direction?: string;
            author_type?: string;
          };
          if (row.direction === "entrada" || row.author_type === "cliente")
            announceIncomingMessage();
          if (row.conversation_id === selectedId && selectedId)
            loadMessages(selectedId);
          loadConversations();
        },
      )
      .subscribe();
    return () => {
      client.removeChannel(channel);
    };
  }, [announceIncomingMessage, loadConversations, loadMessages, selectedId]);
  async function toggleSound() {
    const enabled = !soundEnabled;
    soundEnabledRef.current = enabled;
    setSoundEnabled(enabled);
    window.localStorage.setItem("vp-inbox-sound", enabled ? "on" : "off");
    if (enabled) {
      await ensureNotificationAudio();
      await playNotificationSound();
    }
  }
  const filtered = useMemo(
    () =>
      conversations.filter(
        (item) =>
          `${item.lead?.name || ""} ${item.lead?.phone || ""} ${channelLabels[item.channel]}`
            .toLowerCase()
            .includes(query.trim().toLowerCase()) &&
          (statusFilter === "todos" ||
            (statusFilter === "nao_lidas" && item.unread_count > 0) ||
            (statusFilter === "humano" && item.control_mode === "humano") ||
            (statusFilter === "ia" && item.control_mode === "ia") ||
            item.status === statusFilter),
      ),
    [conversations, query, statusFilter],
  );
  const stats = useMemo(
    () => ({
      total: conversations.length,
      unread: conversations.reduce((sum, item) => sum + item.unread_count, 0),
      human: conversations.filter(
        (item) =>
          item.control_mode === "humano" || item.status === "aguardando_equipe",
      ).length,
      urgent: conversations.filter((item) =>
        ["urgente", "alta"].includes(item.priority),
      ).length,
    }),
    [conversations],
  );
  const lastInbound = [...messages]
    .reverse()
    .find((message) => message.direction === "entrada");
  const qualification = selected?.lead?.qualification_data || {};
  const intent =
    textValue(qualification.intent) ||
    textValue(qualification.interesse) ||
    textValue(qualification.destination) ||
    "A identificar";
  const sentiment =
    textValue(qualification.sentiment) ||
    textValue(qualification.sentimento) ||
    "Neutro";
  const temperature =
    textValue(qualification.temperature) ||
    textValue(qualification.temperatura) ||
    "Em análise";
  const waitMinutes =
    selected?.status === "aguardando_equipe"
      ? slaMinutes(selected.last_customer_message_at)
      : 0;
  const slaLabel =
    waitMinutes >= 60
      ? `${Math.floor(waitMinutes / 60)}h ${waitMinutes % 60}min`
      : waitMinutes
        ? `${waitMinutes} min`
        : "No prazo";
  const suggestedReplies = [
    "Olá! Sou da equipe Viagem Perfeita. Vou continuar seu atendimento por aqui.",
    "Obrigado pelas informações. Vou conferir os dados oficiais e retorno com a orientação correta.",
    "Para ajudar melhor, qual destino e período você tem em mente?",
    "Vou transferir esta solicitação para um consultor responsável continuar com você.",
  ];
  async function rpc(name: string, args: Record<string, unknown>) {
    const client = getSupabaseBrowserClient();
    if (!client || actionPending) return;
    setActionPending(name);
    setNotice("");
    const { error } = await client.rpc(name, args);
    setNotice(
      error ? `A ação não foi concluída: ${error.message}` : "Ação concluída.",
    );
    await loadConversations();
    if (selectedId) await loadMessages(selectedId);
    setActionPending(null);
  }
  async function send() {
    const client = getSupabaseBrowserClient(),
      text = draft.trim();
    if (!client || !selected || !text || sending) return;
    if (!["whatsapp", "instagram"].includes(selected.channel)) {
      setNotice("O envio humano deste canal ainda não está disponível.");
      return;
    }
    setSending(true);
    setNotice("");
    const functionName =
      selected.channel === "instagram"
        ? "instagram-agent-send"
        : "whatsapp-agent-send";
    const { data, error } = await client.functions.invoke(functionName, {
      body: {
        conversationId: selected.id,
        message: text,
        idempotencyKey: crypto.randomUUID(),
      },
    });
    setSending(false);
    if (error || data?.status !== "enviado") {
      setNotice(
        data?.error
          ? `Envio não concluído: ${data.error}`
          : error?.message
            ? `Envio não concluído: ${error.message}`
            : "Não foi possível enviar a mensagem.",
      );
      return;
    }
    setDraft("");
    setNotice("Mensagem enviada.");
    await loadMessages(selected.id);
  }
  async function saveNote() {
    const client = getSupabaseBrowserClient(),
      content = noteDraft.trim();
    if (!client || !selected?.lead?.id || !content || savingNote) return;
    setSavingNote(true);
    setNotice("");
    const {
      data: { user },
    } = await client.auth.getUser();
    const { error } = user
      ? await client
          .from("lead_notes")
          .insert({
            lead_id: selected.lead.id,
            author_id: user.id,
            content,
            is_private: true,
          })
      : { error: new Error("Sessão não encontrada") };
    setSavingNote(false);
    if (error) {
      setNotice(`Nota não salva: ${error.message}`);
      return;
    }
    setNoteDraft("");
    setNotice("Nota interna salva. Ela não foi enviada ao cliente.");
    await loadNotes(selected.lead.id);
  }
  return (
    <section className="wa-inbox wa-channel-inbox" aria-label="Caixa de entrada omnichannel">
      <aside className="wa-list">
        <header>
          <div>
            <small>ATENDIMENTO OMNICHANNEL</small>
            <h2>Conversas</h2>
          </div>
          <div className="wa-header-actions">
            <button
              onClick={toggleSound}
              aria-label={soundEnabled ? "Silenciar alertas" : "Ativar alertas sonoros"}
              title={soundEnabled ? "Alertas sonoros ativados" : "Alertas sonoros silenciados"}
            >
              {soundEnabled ? <Volume2 /> : <VolumeX />}
            </button>
            <button onClick={loadConversations} aria-label="Atualizar">
              <RefreshCw />
            </button>
          </div>
        </header>
        {incomingAlert ? (
          <div className="wa-incoming-alert" role="status" aria-live="assertive">
            <MessageCircle />
            {incomingAlert}
          </div>
        ) : null}
        <div className="campaign-rates">
          <span>
            Total <b>{stats.total}</b>
          </span>
          <span>
            Não lidas <b>{stats.unread}</b>
          </span>
          <span>
            Humano <b>{stats.human}</b>
          </span>
          <span>
            Prioridade <b>{stats.urgent}</b>
          </span>
        </div>
        <label className="wa-search">
          <Search />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Nome, telefone ou canal"
          />
        </label>
        <div className="wa-actions">
          <Filter />
          <select
            aria-label="Filtrar situação"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="todos">Todas as situações</option>
            <option value="nao_lidas">Não lidas</option>
            <option value="ia">Com IA</option>
            <option value="humano">Com atendente</option>
            <option value="aguardando_equipe">Aguardando equipe</option>
          </select>
        </div>
        {notice && !selected ? (
          <div className="wa-notice" role="alert">
            {notice}
          </div>
        ) : null}
        <div className="wa-channel-grid">
          {(["whatsapp", "instagram", "facebook"] as const).map((channel) => {
            const items = filtered.filter((item) => item.channel === channel);
            const unread = conversations.reduce(
              (sum, item) => sum + (item.channel === channel ? item.unread_count : 0),
              0,
            );
            const title = channel === "facebook" ? "Facebook / Messenger" : channelLabels[channel];
            return (
              <section className="wa-channel-card" key={channel} aria-label={title}>
                <header><h3>{title}</h3><span>{unread} não lidas</span></header>
                <div className="wa-conversation-list" tabIndex={0} role="region" aria-label={`Conversas do ${title}`}>
          {loading ? (
            <p>Carregando…</p>
          ) : items.length ? (
            items.map((item) => (
              <button
                className={item.id === selectedId ? "active" : ""}
                aria-pressed={item.id === selectedId}
                onClick={() => {
                  setSelectedId(item.id);
                  document.getElementById("wa-selected-thread")?.focus();
                }}
                key={item.id}
              >
                <span className="wa-avatar">
                  {(item.lead?.name || channelLabels[item.channel])
                    .slice(0, 1)
                    .toUpperCase()}
                </span>
                <span>
                  <strong>
                    {item.lead?.name || item.contact_wa_id || "Contato"}
                    {item.unread_count > 0
                      ? ` · ${item.unread_count} nova(s)`
                      : ""}
                  </strong>
                  <small>
                    {labels[item.status] || item.status} ·{" "}
                    {when(item.last_message_at)}
                  </small>
                </span>
                {["urgente", "alta"].includes(item.priority) ? <i /> : null}
              </button>
            ))
          ) : (
            <p>Nenhuma conversa encontrada.</p>
          )}
                </div>
              </section>
            );
          })}
        </div>
      </aside>
      <main className="wa-thread" id="wa-selected-thread" tabIndex={-1} aria-label="Conversa selecionada">
        {selected ? (
          <>
            <header>
              <div>
                <strong>
                  {selected.lead?.name ||
                    `Contato ${channelLabels[selected.channel]}`}
                </strong>
                <small>
                  {channelLabels[selected.channel]} ·{" "}
                  {selected.lead?.phone ||
                    selected.contact_wa_id ||
                    selected.external_thread_id ||
                    "Identidade protegida"}{" "}
                  · {selected.assignee?.full_name || "Sem responsável"}
                </small>
              </div>
              <span className={`wa-mode ${selected.control_mode}`}>
                <Circle />
                {selected.control_mode === "ia"
                  ? "IA atendendo"
                  : selected.control_mode === "humano"
                    ? "Atendimento humano"
                    : "Em espera"}
              </span>
            </header>
            <div className="wa-actions" aria-busy={Boolean(actionPending)}>
              <button
                disabled={Boolean(actionPending)}
                onClick={() =>
                  rpc("claim_conversation", {
                    target_conversation_id: selected.id,
                  })
                }
              >
                <UserRoundCheck />
                {actionPending === "claim_conversation" ? "Assumindo…" : "Assumir"}
              </button>
              <label>
                <Users />
                <select
                  aria-label="Transferir conversa"
                  value=""
                  onChange={(e) =>
                    e.target.value &&
                    rpc("transfer_conversation", {
                      target_conversation_id: selected.id,
                      target_profile_id: e.target.value,
                      target_queue_id: null,
                      transfer_reason: "Transferência pela caixa de entrada",
                    })
                  }
                >
                  <option value="">Transferir…</option>
                  {profiles.map((profile) => (
                    <option value={profile.id} key={profile.id}>
                      {profile.full_name}
                    </option>
                  ))}
                </select>
              </label>
              <button
                onClick={() =>
                  rpc("return_conversation_to_ai", {
                    target_conversation_id: selected.id,
                    context_summary:
                      "Atendimento humano concluído pela caixa de entrada.",
                    resume_at: new Date().toISOString(),
                  })
                }
              >
                <Bot />
                Devolver à IA
              </button>
            </div>
            <div className="wa-messages" ref={messagesViewport} tabIndex={0}>
              {messages.map((message) => (
                <article
                  className={`${message.direction} ${message.author_type}`}
                  key={message.id}
                >
                  <small>
                    {message.author_type === "cliente"
                      ? selected.lead?.name || "Cliente"
                      : message.author_type === "ia"
                        ? "Assistente IA"
                        : message.author_type === "humano"
                          ? "Consultor"
                          : "Sistema"}
                  </small>
                  <p>{message.body || `[${message.author_type}]`}</p>
                  {message.delivery_status === "falhou" &&
                  message.error_message ? (
                    <small role="alert">
                      Falha de entrega: {message.error_message}
                    </small>
                  ) : null}
                  <time>
                    {when(message.sent_at)}
                    {message.direction === "saida" ? (
                      <CheckCheck
                        aria-label={message.delivery_status || "pendente"}
                      />
                    ) : null}
                  </time>
                </article>
              ))}
            </div>
            {selected.control_mode === "humano" &&
            ["whatsapp", "instagram"].includes(selected.channel) ? (
              <div className="wa-actions wa-suggestions">
                <Bot />
                {suggestedReplies.map((text) => (
                  <button key={text} onClick={() => setDraft(text)}>
                    {text.slice(0, 42)}…
                  </button>
                ))}
              </div>
            ) : null}
            {notice ? (
              <div className="wa-notice" role="status">
                {notice}
              </div>
            ) : null}
            <footer>
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={
                  selected.control_mode === "humano"
                    ? ["whatsapp", "instagram"].includes(selected.channel)
                      ? `Digite sua mensagem para o ${channelLabels[selected.channel]}…`
                      : "O envio externo deste canal ainda não está disponível"
                    : "Assuma a conversa antes de responder"
                }
                disabled={
                  selected.control_mode !== "humano" ||
                  !["whatsapp", "instagram"].includes(selected.channel)
                }
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    send();
                  }
                }}
              />
              <button
                onClick={send}
                disabled={
                  selected.control_mode !== "humano" ||
                  !["whatsapp", "instagram"].includes(selected.channel) ||
                  !draft.trim() ||
                  sending
                }
                aria-label="Enviar mensagem"
              >
                <Send />
              </button>
            </footer>
          </>
        ) : (
          <div className="wa-thread-empty">
            <MessageCircle />
            <h2>Selecione uma conversa</h2>
            <p>As mensagens recebidas aparecem aqui em tempo real.</p>
          </div>
        )}
      </main>
      <aside className="wa-details">
        {selected ? (
          <>
            <h3>Cliente 360º</h3>
            <div className="wa-insights">
              <span>
                <Tag />
                Intenção<b>{intent}</b>
              </span>
              <span>
                <Bot />
                Sentimento<b>{sentiment}</b>
              </span>
              <span>
                <Circle />
                Temperatura<b>{temperature}</b>
              </span>
              <span className={waitMinutes >= 15 ? "late" : ""}>
                <Clock3 />
                Prazo<b>{slaLabel}</b>
              </span>
            </div>
            <dl>
              <dt>Canal</dt>
              <dd>{channelLabels[selected.channel]}</dd>
              <dt>Status</dt>
              <dd>{labels[selected.status] || selected.status}</dd>
              <dt>Prioridade</dt>
              <dd>{selected.priority}</dd>
              <dt>Fila</dt>
              <dd>{selected.queue?.name || "Fila geral"}</dd>
              <dt>Responsável</dt>
              <dd>{selected.assignee?.full_name || "Sem responsável"}</dd>
              <dt>Telefone</dt>
              <dd>{selected.lead?.phone || selected.contact_wa_id || "—"}</dd>
              <dt>E-mail</dt>
              <dd>{selected.lead?.email || "—"}</dd>
              <dt>Cidade</dt>
              <dd>
                {[selected.lead?.city, selected.lead?.state]
                  .filter(Boolean)
                  .join("/") || "—"}
              </dd>
              <dt>Origem</dt>
              <dd>
                {selected.lead?.source || channelLabels[selected.channel]}
              </dd>
              <dt>Última mensagem</dt>
              <dd>
                <Clock3 />
                {when(selected.last_message_at)}
              </dd>
              <dt>Primeira resposta</dt>
              <dd>{when(selected.first_response_at)}</dd>
            </dl>
            <div className="wa-ai-note">
              <Bot />
              <div>
                <strong>Leitura rápida da IA</strong>
                <p>
                  {selected.ai_handoff_summary ||
                    lastInbound?.body ||
                    "Ainda não há conteúdo suficiente para resumir esta conversa."}
                </p>
              </div>
            </div>
            {selected.lead?.id ? (
              <div className="wa-notes">
                <strong>
                  <FileText />
                  Notas internas
                </strong>
                <div className="wa-note-form">
                  <textarea
                    value={noteDraft}
                    onChange={(e) => setNoteDraft(e.target.value)}
                    placeholder="Registre um contexto que não será enviado ao cliente"
                  />
                  <button
                    onClick={saveNote}
                    disabled={!noteDraft.trim() || savingNote}
                  >
                    {savingNote ? "Salvando…" : "Salvar nota"}
                  </button>
                </div>
                {notes.length ? (
                  <div className="wa-note-list">
                    {notes.map((note) => (
                      <article key={note.id}>
                        <p>{note.content}</p>
                        <small>
                          {note.author?.full_name || "Equipe"} ·{" "}
                          {when(note.created_at)}
                        </small>
                      </article>
                    ))}
                  </div>
                ) : (
                  <small>Nenhuma nota interna registrada.</small>
                )}
              </div>
            ) : null}
            <div className="wa-ai-note">
              <Bot />
              <div>
                <strong>Controle IA/humano</strong>
                <p>
                  Ao assumir, a IA pausa imediatamente. Ao devolver, ela recebe
                  o histórico e pode continuar.
                </p>
              </div>
            </div>
          </>
        ) : null}
      </aside>
    </section>
  );
}
