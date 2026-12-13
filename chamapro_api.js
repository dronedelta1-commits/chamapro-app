// =====================================================================
// ChamaPro: camada de acesso ao banco (Supabase). Liga o app às funções e
// regras de chamapro_schema.sql.
//
// STATUS: testada só contra um banco SIMULADO (chamapro_api_test.mjs).
// NÃO foi testada com Supabase real. Rode antes chamapro_tests.sql.
//
// USO (app hospedado de verdade; páginas publicadas no Claude bloqueiam rede):
//   <script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4"></script>
//   <script type="module">
//     import { criarApi, umaVez } from './chamapro_api.mjs';
//     const sb = supabase.createClient(URL_DO_PROJETO, CHAVE_ANON);   // chave "anon" é pública
//     const api = criarApi(sb);
//   </script>
// NUNCA coloque a chave service_role no app. Ela só vale em servidor.
//
// Toda função devolve { ok:true, data } ou { ok:false, erro:"mensagem simples" }.
// Mensagens técnicas nunca chegam à tela.
// =====================================================================

const MSG = {
  FORBIDDEN: 'Você não tem permissão para fazer isso.',
  REQUEST_ALREADY_TAKEN: 'Este chamado já foi aceito por outro profissional.',
  REQUEST_NOT_OPEN: 'Este chamado não está mais aberto.',
  OFFER_NOT_FOUND: 'Chamado não encontrado.',
  OFFER_NOT_AVAILABLE: 'Você já respondeu a este chamado.',
  NOT_ELIGIBLE: 'Para aceitar chamados, seu cadastro precisa estar aprovado, completo e com assinatura ativa.',
  RATE_LIMITED: 'Você enviou muitos pedidos em pouco tempo. Tente de novo mais tarde.',
  INVALID_CATEGORY: 'Escolha um serviço válido.',
  INVALID_TRANSITION: 'Essa mudança de situação não é permitida agora.',
  REQUEST_NOT_FOUND: 'Pedido não encontrado.',
  NOT_COMPLETED: 'Você só pode avaliar depois que o serviço for concluído.',
  ALREADY_REVIEWED: 'Você já avaliou este serviço.',
  INVALID_RATING: 'A nota deve ser de 1 a 5.',
  INVALID_QUOTE: 'Informe um valor válido.',
  PHOTO_LIMIT: 'Limite de 6 fotos por pedido.',
  REASON_REQUIRED: 'Informe o motivo.',
  CANNOT_BLOCK_SELF: 'Você não pode bloquear a própria conta.',
};
const POR_CODIGO = {
  '23514': 'Alguns dados estão inválidos. Confira e tente de novo.',
  '42501': 'Você não tem permissão para fazer isso.',
  '23505': 'Este registro já existe.',
};

export function traduzirErro(e) {
  const msg = String((e && e.message) || '');
  if (MSG[msg]) return MSG[msg];
  if (/failed to fetch|network|offline|load failed/i.test(msg))
    return 'Sem conexão com a internet. Verifique e tente de novo.';
  if ((e && e.status === 401) || /jwt|session|not authenticated/i.test(msg)) return 'Sua sessão expirou. Entre novamente.';
  if (/invalid login credentials/i.test(msg)) return 'E-mail ou senha incorretos.';
  if (/already registered|already exists/i.test(msg)) return 'Este e-mail já tem conta. Use "Já tenho conta".';
  if (/rate limit|too many/i.test(msg)) return 'Muitas tentativas. Aguarde alguns minutos.';
  return (e && POR_CODIGO[e.code]) || 'Algo deu errado. Tente novamente em instantes.';
}

// Executa uma chamada e padroniza o resultado (nunca lança erro para a tela).
const run = async (fn) => {
  try {
    const { data, error } = await fn();
    if (error) return { ok: false, erro: traduzirErro(error), codigo: error.code || error.message };
    return { ok: true, data };
  } catch (e) {
    return { ok: false, erro: traduzirErro(e) };
  }
};

export const FOTO = { maxBytes: 5 * 1024 * 1024, tipos: ['image/jpeg', 'image/png', 'image/webp'], max: 6 };
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

export function validarFotos(files) {
  if (files.length > FOTO.max) return 'Envie no máximo 6 fotos.';
  for (const f of files) {
    if (!FOTO.tipos.includes(f.type)) return 'Use fotos nos formatos JPG, PNG ou WebP.';
    if (f.size > FOTO.maxBytes) return 'Cada foto deve ter no máximo 5 MB.';
  }
  return null;
}

// Protege contra duplo clique: enquanto uma chamada está em andamento, ignora as outras.
export const umaVez = (fn) => {
  let ocupado = false;
  return async (...a) => {
    if (ocupado) return { ok: false, erro: 'Aguarde, já estamos processando.', ignorado: true };
    ocupado = true;
    try { return await fn(...a); } finally { ocupado = false; }
  };
};

const soDigitos = (s) => String(s || '').replace(/\D/g, '');
const email = (s) => String(s || '').trim().toLowerCase();

export function criarApi(sb) {
  const uid = async () => (await sb.auth.getUser()).data.user?.id;
  const fotos = sb.storage ? () => sb.storage.from('request-photos') : null;
  const invocar = async (nome) => {
    try {
      const { data, error } = await sb.functions.invoke(nome);
      if (!error) return { ok: true, data };
      let msg = null; try { msg = (await error.context.json()).erro; } catch { /* resposta sem corpo legível */ }
      return { ok: false, erro: msg || traduzirErro(error) };
    } catch (e) { return { ok: false, erro: traduzirErro(e) }; }
  };

  return {
    // ----- conta -----
    cadastrar: ({ nome, email: e, senha, tipo }) => run(() => sb.auth.signUp({
      email: email(e), password: senha,
      options: { data: { full_name: nome, role: tipo === 'profissional' ? 'professional' : 'client' } } })),
    entrar: (e, senha) => run(() => sb.auth.signInWithPassword({ email: email(e), password: senha })),
    sair: () => run(() => sb.auth.signOut()),
    recuperarSenha: (e) => run(() => sb.auth.resetPasswordForEmail(email(e))),
    meuPerfil: () => run(async () => sb.from('profiles').select('id, role, full_name, phone, blocked').eq('id', await uid()).single()),
    salvarPerfil: ({ nome, telefone }) => run(async () =>
      sb.from('profiles').update({ full_name: nome, phone: soDigitos(telefone) }).eq('id', await uid())),
    aceitarTermos: (documento, versao) => run(async () =>
      sb.from('consents').insert({ user_id: await uid(), document: documento, version: versao })),

    // ----- profissional: perfil e serviços -----
    salvarPerfilProfissional: ({ cpf, cidade, bairro, bio, anos, disponivel }) => run(async () =>
      sb.from('professional_profiles').update({
        cpf: soDigitos(cpf) || null, city: cidade, neighborhood: bairro, bio,
        years_experience: anos ?? 0, available: disponivel ?? true }).eq('user_id', await uid())),
    // Grava primeiro os novos e só depois remove os antigos: uma falha no meio nunca deixa o profissional sem serviços.
    definirCategorias: (ids) => run(async () => {
      const id = await uid();
      const up = await sb.from('professional_categories').upsert(ids.map((c) => ({ professional_id: id, category_id: c })));
      if (up.error) return up;
      return sb.from('professional_categories').delete().eq('professional_id', id).not('category_id', 'in', `(${ids.join(',')})`);
    }),
    meuPerfilProfissional: () => run(async () => {
      const id = await uid();
      const [p, c] = await Promise.all([sb.from('professional_profiles').select('*').eq('user_id', id).single(),
        sb.from('professional_categories').select('category_id').eq('professional_id', id)]);
      if (p.error) return p; if (c.error) return c;
      return { data: { ...p.data, category_ids: c.data.map((x) => x.category_id) }, error: null };
    }),
    minhaAssinatura: () => run(() => sb.from('subscriptions').select('period_end, source').order('period_end', { ascending: false }).limit(1)),
    categorias: () => run(() => sb.from('categories').select('id, name').eq('active', true).order('name')),

    // ----- cliente: busca e pedidos -----
    buscarProfissionais: ({ categoriaId, cidade, pagina = 0 } = {}) => run(() => {
      let q = sb.from('public_professionals').select('*')
        .order('is_featured', { ascending: false }).order('rating_avg', { ascending: false, nullsFirst: false })
        .range(pagina * 20, pagina * 20 + 19);
      if (categoriaId) q = q.contains('category_ids', [categoriaId]);
      if (cidade) q = q.ilike('city', String(cidade).replace(/[%_\\]/g, '\\$&'));
      return q;
    }),
    profissional: (id) => run(() => sb.from('public_professionals').select('*').eq('user_id', id).single()),
    avaliacoes: (profissionalId) => run(() => sb.from('public_reviews').select('*')
      .eq('professional_id', profissionalId).order('created_at', { ascending: false }).limit(20)),

    // "chave" identifica ESTE rascunho. Em nova tentativa (falha de rede, F5), reenvie a MESMA chave:
    // o banco devolve o mesmo pedido em vez de criar outro.
    criarPedido: async ({ categoriaId, cidade, bairro, descricao, fotos: arquivos = [], chave }) => {
      const invalida = validarFotos(arquivos);
      if (invalida) return { ok: false, erro: invalida };
      chave = chave || crypto.randomUUID();
      const r = await run(() => sb.rpc('create_service_request', {
        p_category_id: categoriaId, p_city: cidade, p_neighborhood: bairro,
        p_description: descricao, p_idempotency_key: chave }));
      if (!r.ok) return { ...r, chave };
      const anexos = await api_anexar(sb, r.data, arquivos);
      return { ok: true, data: { id: r.data, chave, fotosComFalha: anexos.falhas } };
    },
    anexarFotos: async (pedidoId, arquivos) => {
      const invalida = validarFotos(arquivos);
      if (invalida) return { ok: false, erro: invalida };
      const r = await api_anexar(sb, pedidoId, arquivos);
      return { ok: true, data: { fotosComFalha: r.falhas } };
    },
    meusPedidos: ({ limite = 20 } = {}) => run(() => sb.from('service_requests').select('*').order('created_at', { ascending: false }).limit(limite)),
    pedido: (id) => run(() => sb.from('service_requests').select('*').eq('id', id).single()),
    meusAtendimentos: ({ limite = 20 } = {}) => run(async () => sb.from('service_requests').select('*')
      .eq('assigned_professional_id', await uid()).order('created_at', { ascending: false }).limit(limite)),
    historico: (pedidoId) => run(() => sb.from('request_events').select('*').eq('request_id', pedidoId).order('created_at')),
    urlsDasFotos: (pedidoId) => run(async () => {
      const rows = await sb.from('request_photos').select('storage_path').eq('request_id', pedidoId);
      if (rows.error) return rows;
      const paths = rows.data.map((x) => x.storage_path);
      if (!paths.length) return { data: [], error: null };
      return fotos().createSignedUrls(paths, 300);          // links temporários (5 min), nunca públicos
    }),
    atualizarStatus: (pedidoId, novo, nota) => run(() => sb.rpc('update_request_status', { p_request: pedidoId, p_new: novo, p_note: nota ?? null })),
    avaliar: (pedidoId, nota, texto) => run(() => sb.rpc('submit_review', { p_request: pedidoId, p_rating: nota, p_comment: texto ?? null })),
    denunciar: ({ alvoId, pedidoId, avaliacaoId, motivo, detalhes }) => run(async () =>
      sb.from('reports').insert({ reporter_id: await uid(), target_user_id: alvoId ?? null, request_id: pedidoId ?? null,
        review_id: avaliacaoId ?? null, reason: motivo, details: detalhes ?? null })),

    // ----- profissional: chamados -----
    chamadosRecebidos: () => run(() => sb.from('request_offers')
      .select('id, status, round, created_at, service_requests(id, description, neighborhood, city, category_id, status, created_at)')
      .in('status', ['invited', 'viewed']).order('created_at', { ascending: false }).limit(50)),
    verChamado: (ofertaId) => run(() => sb.rpc('mark_offer_viewed', { p_offer: ofertaId })),
    aceitar: (ofertaId, valor) => run(() => sb.rpc('accept_offer', { p_offer: ofertaId, p_quote: valor ?? null })),
    recusar: (ofertaId) => run(() => sb.rpc('decline_offer', { p_offer: ofertaId })),

    // ----- chat -----
    mensagens: (pedidoId) => run(() => sb.from('messages').select('id, sender_id, body, created_at, read_at')
      .eq('request_id', pedidoId).order('created_at', { ascending: true }).limit(200)),
    // "idMsg" evita mensagem duplicada: se a rede falhar, reenvie com o MESMO idMsg.
    enviarMensagem: async (pedidoId, texto, idMsg) => {
      idMsg = idMsg || crypto.randomUUID();
      const r = await run(async () => sb.from('messages').insert({
        request_id: pedidoId, sender_id: await uid(), body: String(texto || '').trim(), client_msg_id: idMsg }));
      if (!r.ok && r.codigo === '23505') return { ok: true, data: null, idMsg, repetida: true };   // já estava gravada
      return { ...r, idMsg };
    },
    marcarLidas: (pedidoId) => run(() => sb.rpc('mark_messages_read', { p_request: pedidoId })),
    ouvirMensagens: (pedidoId, cb) => {
      const canal = sb.channel('msg-' + pedidoId)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: `request_id=eq.${pedidoId}` },
            (p) => cb(p.new)).subscribe();
      return () => sb.removeChannel(canal);
    },

    // ----- avisos -----
    contarAvisos: () => run(async () => { const r = await sb.from('notifications').select('id', { count: 'exact', head: true }).is('read_at', null); return { data: r.count ?? 0, error: r.error }; }),
    ouvirAvisos: (userId, cb) => {
      const canal = sb.channel('avisos-' + userId)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${userId}` }, (p) => cb(p.new)).subscribe();
      return () => sb.removeChannel(canal);
    },
    consentimentos: () => run(() => sb.from('consents').select('document, version')),
    precoAssinatura: () => run(() => sb.from('app_settings').select('price_cents, cycle_days').single()),
    // As funções do servidor respondem com mensagens em português (ex.: "Aguarde a aprovação do seu cadastro para assinar.").
    iniciarAssinatura: () => invocar('criar-cobranca'),
    exportarMeusDados: () => run(() => sb.rpc('export_my_data')),
    excluirConta: () => invocar('excluir-conta'),
    avisos: () => run(() => sb.from('notifications').select('*').order('created_at', { ascending: false }).limit(50)),
    lerAviso: (id) => run(() => sb.rpc('mark_notification_read', { p_id: id })),

    // ----- administrador (o servidor confere o papel em toda chamada) -----
    admin: {
      profissionais: () => run(() => sb.from('professional_profiles')
        .select('user_id, status, status_reason, city, created_at, profiles(full_name, phone, blocked)').order('created_at', { ascending: false }).limit(100)),
      decidirCadastro: (id, status, motivo) => run(() => sb.rpc('admin_review_professional', { p_pro: id, p_status: status, p_reason: motivo ?? null })),
      cortesia: (id, dias) => run(() => sb.rpc('admin_grant_courtesy', { p_pro: id, p_days: dias })),
      bloquear: (id, bloqueado, motivo) => run(() => sb.rpc('admin_set_blocked', { p_user: id, p_blocked: bloqueado, p_reason: motivo })),
      moderarAvaliacao: (id, status, nota) => run(() => sb.rpc('admin_moderate_review', { p_review: id, p_status: status, p_note: nota ?? null })),
      resolverDenuncia: (id, status, nota) => run(() => sb.rpc('admin_resolve_report', { p_report: id, p_status: status, p_note: nota ?? null })),
      denuncias: () => run(() => sb.from('reports').select('*').order('created_at', { ascending: false }).limit(100)),
      indicadores: () => run(async () => {
        const c = (t, f) => { let q = sb.from(t).select('*', { count: 'exact', head: true }); for (const [k, v] of Object.entries(f)) q = q.eq(k, v); return q; };
        const r = await Promise.all([c('professional_profiles', { status: 'pending' }), c('professional_profiles', { status: 'approved' }),
          c('profiles', { role: 'client' }), c('service_requests', { status: 'open' }), c('service_requests', { status: 'in_progress' }),
          c('service_requests', { status: 'completed' }), c('reports', { status: 'open' })]);
        const ruim = r.find((x) => x.error); if (ruim) return { data: null, error: ruim.error };
        const [pendentes, aprovados, clientes, abertos, andamento, concluidos, denuncias] = r.map((x) => x.count ?? 0);
        return { data: { pendentes, aprovados, clientes, abertos, andamento, concluidos, denuncias }, error: null };
      }),
      auditoria: () => run(() => sb.from('audit_log').select('id, action, target_type, created_at, profiles(full_name)').order('created_at', { ascending: false }).limit(100)),
      categorias: () => run(() => sb.from('categories').select('id, name, active').order('name')),
      criarCategoria: (nome) => run(() => sb.from('categories').insert({ name: String(nome).trim() })),
      editarCategoria: (id, campos) => run(() => sb.from('categories').update(campos).eq('id', id)),
      usuarios: ({ busca = '', limite = 30 } = {}) => run(() => {
        let q = sb.from('profiles').select('id, full_name, role, blocked, created_at').neq('role', 'admin').order('created_at', { ascending: false }).limit(limite);
        if (busca.trim()) q = q.ilike('full_name', '%' + busca.trim().replace(/[%_\\]/g, '\\$&') + '%');
        return q;
      }),
      configuracoes: () => run(() => sb.from('app_settings').select('group_size, cycle_days, response_minutes, price_cents').single()),
      salvarConfig: (c) => run(() => sb.from('app_settings').update(c).eq('id', true)),
    },
  };
}

// Envia as fotos uma a uma; uma foto com problema não derruba as outras.
async function api_anexar(sb, pedidoId, arquivos) {
  const falhas = [];
  for (const f of arquivos) {
    try {
      const path = `${pedidoId}/${crypto.randomUUID()}.${EXT[f.type]}`;
      const up = await sb.storage.from('request-photos').upload(path, f, { contentType: f.type, upsert: false });
      if (up.error) { falhas.push(f.name); continue; }
      const ins = await sb.from('request_photos').insert({ request_id: pedidoId, storage_path: path, mime_type: f.type, size_bytes: f.size });
      if (ins.error) falhas.push(f.name);
    } catch { falhas.push(f.name); }
  }
  return { falhas };
}
