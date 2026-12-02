/**
 * TrelloClone — Supabase Data Layer, Cloud Seeder & Realtime Sync
 */

window.TrelloState = (() => {
  'use strict';

  const LABEL_COLORS = [
    '#216e4e',
    '#7f5f01',
    '#a54800',
    '#ae2e24',
    '#5e4db2',
    '#0055cc',
    '#206a83',
    '#943d73',
    '#4c566a',
    '#4bce97',
  ];

  const COVER_PRESETS = [
    '#4bce97',
    '#f5cd47',
    '#fea362',
    '#f87168',
    '#9f8fef',
    '#579dff',
    '#6cc3e0',
    '#e774bb',
    'linear-gradient(135deg, #4b2369, #b84276)',
    'linear-gradient(135deg, #0747a6, #00b8d9)',
  ];

  /** Always produces a valid UUIDv4 string compatible with Postgres `uuid` columns */
  function uid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  function offsetDate(days) {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return d.toISOString().split('T')[0];
  }

  /* --------------------------------------------------------------------------
     DB Row Mappers
     -------------------------------------------------------------------------- */

  function mapCardFromDb(row) {
    return {
      id: row.id,
      boardId: row.board_id,
      containerId: row.list_id || 'inbox',
      title: row.title,
      description: row.description || '',
      completed: Boolean(row.completed),
      cover: row.cover || '',
      labels: Array.isArray(row.labels) ? row.labels : [],
      dueDate: row.due_date || '',
      checklist: Array.isArray(row.checklist) ? row.checklist : [],
      activity: Array.isArray(row.activity) ? row.activity : [],
      position: typeof row.position === 'number' ? row.position : 0,
      createdAt: row.created_at ? new Date(row.created_at).getTime() : Date.now(),
    };
  }

  function mapCardToDb(card, userId) {
    return {
      id: card.id,
      user_id: userId,
      board_id: card.boardId || null,
      list_id: card.containerId === 'inbox' ? null : card.containerId,
      title: card.title,
      description: card.description || '',
      completed: Boolean(card.completed),
      cover: card.cover || '',
      labels: card.labels || [],
      due_date: card.dueDate || null,
      checklist: card.checklist || [],
      activity: card.activity || [],
      position: card.position ?? 0,
    };
  }

  /* --------------------------------------------------------------------------
     Workspace Fetch & Demo Seed in Supabase Postgres
     -------------------------------------------------------------------------- */

  async function fetchWorkspace(sb, userId) {
    const [boardsRes, listsRes, labelsRes, cardsRes] = await Promise.all([
      sb.from('boards').select('*').order('position', { ascending: true }).order('created_at', { ascending: true }),
      sb.from('lists').select('*').order('position', { ascending: true }).order('created_at', { ascending: true }),
      sb.from('labels').select('*').order('created_at', { ascending: true }),
      sb.from('cards').select('*').order('position', { ascending: true }).order('created_at', { ascending: true }),
    ]);

    if (boardsRes.error) throw boardsRes.error;
    if (listsRes.error) throw listsRes.error;
    if (labelsRes.error) throw labelsRes.error;
    if (cardsRes.error) throw cardsRes.error;

    if (boardsRes.data.length === 0) {
      return seedDemoWorkspace(sb, userId);
    }

    const boards = boardsRes.data.map((b) => ({
      id: b.id,
      title: b.title,
      background: b.background || 'trello-gradient',
      starred: Boolean(b.starred),
      position: b.position ?? 0,
      lists: listsRes.data
        .filter((l) => l.board_id === b.id)
        .map((l) => ({
          id: l.id,
          boardId: l.board_id,
          title: l.title,
          collapsed: Boolean(l.collapsed),
          position: l.position ?? 0,
        })),
    }));

    const labels = labelsRes.data.map((l) => ({
      id: l.id,
      name: l.name,
      color: l.color,
    }));

    const cards = cardsRes.data.map(mapCardFromDb);

    return {
      activeBoardId: boards[0].id,
      activeView: 'board',
      inboxCollapsed: window.innerWidth <= 820,
      inboxSort: 'manual',
      inboxHideCompleted: false,
      labelsExpanded: false,
      boards,
      labels,
      cards,
      notifications: [
        { id: 'n1', text: 'Cloud sync is live across mobile, tablet & laptop', time: 'Now', read: false },
      ],
    };
  }

  async function seedDemoWorkspace(sb, userId) {
    const labelRows = [
      { id: uid(), user_id: userId, name: 'Urgent', color: '#ae2e24' },
      { id: uid(), user_id: userId, name: 'Design', color: '#943d73' },
      { id: uid(), user_id: userId, name: 'Dev', color: '#0055cc' },
      { id: uid(), user_id: userId, name: 'RAG Project', color: '#5e4db2' },
      { id: uid(), user_id: userId, name: 'Starter', color: '#216e4e' },
    ];

    const mainBoardId = uid();
    const sprintBoardId = uid();
    const boardRows = [
      { id: mainBoardId, user_id: userId, title: 'My Trello Board', background: 'trello-gradient', starred: true, position: 0 },
      { id: sprintBoardId, user_id: userId, title: 'Product Launch Sprint', background: 'ocean-blue', starred: false, position: 1 },
    ];

    const listToday = uid();
    const listWeek = uid();
    const listLater = uid();
    const listProgress = uid();
    const listDone = uid();
    const listSprint1 = uid();
    const listSprint2 = uid();

    const listRows = [
      { id: listToday, user_id: userId, board_id: mainBoardId, title: 'Today', collapsed: false, position: 0 },
      { id: listWeek, user_id: userId, board_id: mainBoardId, title: 'This Week', collapsed: false, position: 1 },
      { id: listLater, user_id: userId, board_id: mainBoardId, title: 'Later', collapsed: false, position: 2 },
      { id: listProgress, user_id: userId, board_id: mainBoardId, title: 'In Progress', collapsed: false, position: 3 },
      { id: listDone, user_id: userId, board_id: mainBoardId, title: 'Completed', collapsed: false, position: 4 },
      { id: listSprint1, user_id: userId, board_id: sprintBoardId, title: 'Backlog', collapsed: false, position: 0 },
      { id: listSprint2, user_id: userId, board_id: sprintBoardId, title: 'Shipped', collapsed: false, position: 1 },
    ];

    const [lblUrgent, lblDesign, lblDev, lblRag, lblStarter] = labelRows;
    const now = Date.now();

    const cardRows = [
      {
        id: uid(),
        user_id: userId,
        board_id: mainBoardId,
        list_id: null, // Inbox
        title: 'RAG Project',
        description: 'Build semantic chunking pipeline and benchmark vector retrieval accuracy.\n- Evaluate embedding models\n- Add hybrid search',
        completed: false,
        cover: '#5e4db2',
        labels: [lblRag.id, lblDev.id],
        due_date: offsetDate(1),
        checklist: [
          { id: uid(), text: 'Set up document loader & splitter', done: true },
          { id: uid(), text: 'Index sample PDFs in vector store', done: true },
          { id: uid(), text: 'Benchmark top-k recall', done: false },
          { id: uid(), text: 'Wire citation UI chips', done: false },
        ],
        activity: [{ id: uid(), text: 'Created card in Inbox', time: now - 3600000, isComment: false }],
        position: 1000,
      },
      {
        id: uid(),
        user_id: userId,
        board_id: mainBoardId,
        list_id: null, // Inbox
        title: 'Quick capture: Sync test across devices',
        description: 'Drag this card to Today on one device and watch it update live everywhere.',
        completed: false,
        cover: '',
        labels: [lblDesign.id],
        due_date: null,
        checklist: [],
        activity: [],
        position: 2000,
      },
      {
        id: uid(),
        user_id: userId,
        board_id: mainBoardId,
        list_id: listToday,
        title: 'Start using Trello',
        description: 'Drag cards between Inbox and Lists, or open to add checklists, labels, covers, and due dates.',
        completed: false,
        cover: 'linear-gradient(135deg, #0747a6, #00b8d9)',
        labels: [lblStarter.id],
        due_date: offsetDate(0),
        checklist: [
          { id: uid(), text: 'Drag a card from Inbox onto Today', done: true },
          { id: uid(), text: 'Open Planner in the bottom dock', done: false },
        ],
        activity: [],
        position: 1000,
      },
      {
        id: uid(),
        user_id: userId,
        board_id: mainBoardId,
        list_id: listToday,
        title: 'Finalize onboarding flow copy',
        description: 'Review overdue badge styling and mobile touch targets.',
        completed: false,
        cover: '',
        labels: [lblUrgent.id, lblDesign.id],
        due_date: offsetDate(-1),
        checklist: [],
        activity: [],
        position: 2000,
      },
      {
        id: uid(),
        user_id: userId,
        board_id: mainBoardId,
        list_id: listWeek,
        title: 'Trello Starter Guide',
        description: 'Shortcuts:\n- **N** or **C**: Quick create\n- **F**: Search\n- **B**: Switch boards',
        completed: false,
        cover: '#4bce97',
        labels: [lblStarter.id],
        due_date: offsetDate(3),
        checklist: [
          { id: uid(), text: 'Try Soft Neumorphic background', done: false },
        ],
        activity: [],
        position: 1000,
      },
      {
        id: uid(),
        user_id: userId,
        board_id: mainBoardId,
        list_id: listLater,
        title: 'Install PWA on phone & tablet',
        description: 'Use "Add to Home Screen" or Install App in the top-right Account menu.',
        completed: false,
        cover: '',
        labels: [lblDev.id],
        due_date: offsetDate(5),
        checklist: [],
        activity: [],
        position: 1000,
      },
      {
        id: uid(),
        user_id: userId,
        board_id: mainBoardId,
        list_id: listProgress,
        title: 'Supabase Realtime multi-device sync',
        description: 'Live Postgres updates subscribed over WebSockets.',
        completed: false,
        cover: '#579dff',
        labels: [lblDev.id],
        due_date: offsetDate(1),
        checklist: [
          { id: uid(), text: 'Email & Google OAuth', done: true },
          { id: uid(), text: 'Row Level Security policies', done: true },
          { id: uid(), text: 'Realtime postgres_changes channel', done: true },
        ],
        activity: [],
        position: 1000,
      },
      {
        id: uid(),
        user_id: userId,
        board_id: mainBoardId,
        list_id: listDone,
        title: 'Set up Postgres schema & RLS',
        description: 'Boards, lists, cards, and labels tables scoped to auth.uid().',
        completed: true,
        cover: '',
        labels: [lblDev.id],
        due_date: offsetDate(0),
        checklist: [],
        activity: [],
        position: 1000,
      },
      {
        id: uid(),
        user_id: userId,
        board_id: sprintBoardId,
        list_id: listSprint1,
        title: 'Prepare launch announcement',
        description: 'Draft release notes and screenshots.',
        completed: false,
        cover: '#9f8fef',
        labels: [lblDesign.id],
        due_date: offsetDate(2),
        checklist: [],
        activity: [],
        position: 1000,
      },
    ];

    const { error: lErr } = await sb.from('labels').insert(labelRows);
    if (lErr) throw lErr;
    const { error: bErr } = await sb.from('boards').insert(boardRows);
    if (bErr) throw bErr;
    const { error: listErr } = await sb.from('lists').insert(listRows);
    if (listErr) throw listErr;
    const { error: cErr } = await sb.from('cards').insert(cardRows);
    if (cErr) throw cErr;

    return fetchWorkspace(sb, userId);
  }

  async function resetDemoWorkspace(sb, userId) {
    // Delete all user-owned rows; cascading handles lists & list cards
    await sb.from('cards').delete().eq('user_id', userId);
    await sb.from('boards').delete().eq('user_id', userId);
    await sb.from('labels').delete().eq('user_id', userId);
    return seedDemoWorkspace(sb, userId);
  }

  /* --------------------------------------------------------------------------
     Realtime Subscription
     -------------------------------------------------------------------------- */

  function subscribeRealtime(sb, userId, callbacks) {
    const channel = sb
      .channel(`kanban-sync-${userId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'boards', filter: `user_id=eq.${userId}` },
        (payload) => callbacks.onBoardChange(payload)
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'lists', filter: `user_id=eq.${userId}` },
        (payload) => callbacks.onListChange(payload)
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'cards', filter: `user_id=eq.${userId}` },
        (payload) => callbacks.onCardChange(payload)
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'labels', filter: `user_id=eq.${userId}` },
        (payload) => callbacks.onLabelChange(payload)
      )
      .subscribe((status) => {
        if (callbacks.onStatus) callbacks.onStatus(status);
      });

    return channel;
  }

  /* --------------------------------------------------------------------------
     Formatting & Markdown Utilities
     -------------------------------------------------------------------------- */

  function getDueStatus(isoDate, completed) {
    if (!isoDate) return null;
    if (completed) return { type: 'done', label: formatShortDate(isoDate) };

    const today = offsetDate(0);
    const tomorrow = offsetDate(1);
    if (isoDate < today) {
      return { type: 'overdue', label: `Overdue · ${formatShortDate(isoDate)}` };
    }
    if (isoDate <= tomorrow) {
      return { type: 'soon', label: isoDate === today ? 'Today' : 'Tomorrow' };
    }
    return { type: 'normal', label: formatShortDate(isoDate) };
  }

  function formatShortDate(isoDate) {
    if (!isoDate) return '';
    const [y, m, d] = isoDate.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function formatTimestamp(ts) {
    const d = new Date(ts);
    return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function renderSimpleMarkdown(text) {
    if (!text || !text.trim()) {
      return '<p style="opacity:0.6">No description provided.</p>';
    }
    const lines = escapeHtml(text).split('\n');
    let html = '';
    let inList = false;

    lines.forEach((rawLine) => {
      const line = rawLine
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/\*(.+?)\*/g, '<em>$1</em>')
        .replace(/`(.+?)`/g, '<code>$1</code>');

      if (/^\s*[-*]\s+/.test(line)) {
        if (!inList) {
          html += '<ul>';
          inList = true;
        }
        html += `<li>${line.replace(/^\s*[-*]\s+/, '')}</li>`;
      } else {
        if (inList) {
          html += '</ul>';
          inList = false;
        }
        if (line.trim()) {
          html += `<p>${line}</p>`;
        }
      }
    });

    if (inList) html += '</ul>';
    return html;
  }

  return {
    LABEL_COLORS,
    COVER_PRESETS,
    uid,
    offsetDate,
    mapCardFromDb,
    mapCardToDb,
    fetchWorkspace,
    resetDemoWorkspace,
    subscribeRealtime,
    getDueStatus,
    formatShortDate,
    formatTimestamp,
    renderSimpleMarkdown,
  };
})();
