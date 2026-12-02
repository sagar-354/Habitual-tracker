/**
 * TrelloClone — Supabase Auth, Realtime Multi-Device Sync, Touch Drag & PWA Controller
 */

(() => {
  'use strict';

  const S = window.TrelloState;

  // Supabase Runtime State
  let sb = null;
  let currentUser = null;
  let isLoadingUserId = null;
  let realtimeChannel = null;
  let authMode = 'signin'; // 'signin' | 'signup'
  let deferredInstallPrompt = null;

  // Workspace State (Hydrated from Supabase Postgres)
  let state = {
    activeBoardId: null,
    activeView: 'board',
    inboxCollapsed: false,
    inboxSort: 'manual',
    inboxHideCompleted: false,
    labelsExpanded: false,
    boards: [],
    labels: [],
    cards: [],
    notifications: [],
  };

  // Ephemeral UI State
  let searchQuery = '';
  let activeLabelFilters = new Set();
  let activeDueFilter = null;
  let activeCardId = null;
  let activeListMenuId = null;
  let plannerWeekOffset = 0;
  let selectedCustomLabelColor = S.LABEL_COLORS[0];
  let selectedNewBoardBg = 'trello-gradient';
  let toastTimer = null;
  let descDebounceTimer = null;

  // Drag State (Desktop HTML5 + Mobile Touch)
  let dragType = null; // 'card' | 'list'
  let draggedCardId = null;
  let draggedListId = null;

  const cardPlaceholder = document.createElement('div');
  cardPlaceholder.className = 'drop-placeholder';

  const listPlaceholder = document.createElement('div');
  listPlaceholder.className = 'list-drop-placeholder';

  // DOM References
  const authScreen = document.getElementById('auth-screen');
  const appRoot = document.getElementById('app-root');
  const authAlertEl = document.getElementById('auth-alert');
  const authSubmitBtn = document.getElementById('auth-submit-btn');

  const syncPill = document.getElementById('sync-status-pill');
  const syncTextEl = document.getElementById('sync-status-text');

  const workspaceSplit = document.getElementById('workspace-split');
  const inboxMobileBackdrop = document.getElementById('inbox-mobile-backdrop');
  const inboxDropzone = document.getElementById('inbox-dropzone');
  const inboxCountEl = document.getElementById('inbox-count');
  const listsTrack = document.getElementById('lists-track');
  const boardListsView = document.getElementById('board-lists-view');
  const plannerView = document.getElementById('planner-view');
  const plannerGrid = document.getElementById('planner-grid');
  const plannerRangeLabel = document.getElementById('planner-range-label');
  const boardTitleInput = document.getElementById('board-title-input');
  const boardStarBtn = document.getElementById('board-star-btn');
  const expandInboxBtn = document.getElementById('expand-inbox-btn');
  const globalSearchInput = document.getElementById('global-search-input');

  /* --------------------------------------------------------------------------
     Supabase Initialization & Auth Flow
     -------------------------------------------------------------------------- */

  function resolveSupabaseCredentials() {
    const cfg = window.SUPABASE_CONFIG || {};
    const url = (cfg.url || '').trim();
    const anonKey = (cfg.anonKey || '').trim();
    const isValid =
      url.startsWith('http') &&
      !url.includes('YOUR_SUPABASE') &&
      anonKey.length > 20 &&
      !anonKey.includes('YOUR_SUPABASE');
    return { url, anonKey, isValid };
  }

  function showAuthAlert(msg, isSuccess = false) {
    authAlertEl.textContent = msg;
    authAlertEl.classList.toggle('is-success', isSuccess);
    authAlertEl.classList.remove('hidden');
  }

  function clearAuthAlert() {
    authAlertEl.classList.add('hidden');
    authAlertEl.textContent = '';
  }

  function setSyncStatus(mode, text) {
    syncPill.classList.remove('is-syncing', 'is-offline');
    if (mode === 'syncing') syncPill.classList.add('is-syncing');
    if (mode === 'offline') syncPill.classList.add('is-offline');
    syncTextEl.textContent = text;
  }

  async function initSupabaseAndAuth() {
    if (window.location.protocol === 'file:') {
      document.getElementById('auth-proto-note').textContent =
        'Tip: Serve over http://localhost or HTTPS for Google OAuth & PWA install.';
    }

    const { url, anonKey, isValid } = resolveSupabaseCredentials();
    if (!isValid || !window.supabase) {
      showAuthScreen();
      showAuthAlert(
        !window.supabase
          ? 'Supabase SDK failed to load. Please check your internet connection and refresh.'
          : 'Supabase configuration is missing in supabase-config.js.'
      );
      return;
    }

    sb = window.supabase.createClient(url, anonKey);

    // Handle active session
    const { data, error } = await sb.auth.getSession();
    if (error) {
      showAuthScreen();
      showAuthAlert(error.message);
    } else if (data?.session?.user) {
      await handleSignedIn(data.session.user);
    } else {
      showAuthScreen();
    }

    // Listen for login/logout/OAuth callbacks
    sb.auth.onAuthStateChange(async (event, session) => {
      if ((event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') && session?.user) {
        if (!currentUser || currentUser.id !== session.user.id) {
          await handleSignedIn(session.user);
        }
      } else if (event === 'SIGNED_OUT') {
        handleSignedOut();
      }
    });
  }

  function showAuthScreen() {
    appRoot.classList.add('hidden');
    authScreen.classList.remove('hidden');
  }

  async function handleSignedIn(user) {
    if (!user || (currentUser && currentUser.id === user.id) || isLoadingUserId === user.id) {
      return;
    }
    isLoadingUserId = user.id;
    authSubmitBtn.disabled = true;
    authSubmitBtn.textContent = 'Loading workspace...';
    setSyncStatus('syncing', 'Loading...');

    try {
      const loaded = await S.fetchWorkspace(sb, user.id);
      currentUser = user;
      state = loaded;

      const email = user.email || 'Account';
      document.getElementById('account-email-display').textContent = email;
      document.getElementById('user-initials').textContent = email.slice(0, 2).toUpperCase();

      authScreen.classList.add('hidden');
      appRoot.classList.remove('hidden');

      setSyncStatus('synced', 'Synced');
      attachRealtimeSubscription(user.id);
      renderAll();
    } catch (err) {
      currentUser = null;
      showAuthScreen();
      setSyncStatus('offline', 'Sync error');
      const msg = err?.message || 'Failed to load workspace.';
      if (/relation .* does not exist|schema cache/i.test(msg)) {
        showAuthAlert('Database tables not found. Run supabase-schema.sql in your Supabase SQL Editor first.');
      } else {
        showAuthAlert(`Workspace load error: ${msg}`);
      }
    } finally {
      isLoadingUserId = null;
      authSubmitBtn.disabled = false;
      authSubmitBtn.textContent = authMode === 'signin' ? 'Log In' : 'Create Account';
    }
  }

  function handleSignedOut() {
    currentUser = null;
    if (realtimeChannel && sb) {
      sb.removeChannel(realtimeChannel);
      realtimeChannel = null;
    }
    state.boards = [];
    state.cards = [];
    state.labels = [];
    closeCardDetailModal();
    showAuthScreen();
  }

  /* --------------------------------------------------------------------------
     Supabase Realtime Sync (Multi-Device Live Updates)
     -------------------------------------------------------------------------- */

  function attachRealtimeSubscription(userId) {
    if (realtimeChannel && sb) {
      sb.removeChannel(realtimeChannel);
    }

    realtimeChannel = S.subscribeRealtime(sb, userId, {
      onStatus(status) {
        if (status === 'SUBSCRIBED') {
          setSyncStatus('synced', 'Live Sync');
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          setSyncStatus('offline', 'Reconnecting');
        }
      },

      onBoardChange(payload) {
        const { eventType, new: row, old } = payload;
        if (eventType === 'DELETE') {
          state.boards = state.boards.filter((b) => b.id !== old.id);
          if (state.activeBoardId === old.id && state.boards.length > 0) {
            state.activeBoardId = state.boards[0].id;
          }
        } else if (eventType === 'INSERT') {
          if (!state.boards.some((b) => b.id === row.id)) {
            state.boards.push({
              id: row.id,
              title: row.title,
              background: row.background || 'trello-gradient',
              starred: Boolean(row.starred),
              position: row.position ?? 0,
              lists: [],
            });
            state.boards.sort((a, b) => a.position - b.position);
          }
        } else if (eventType === 'UPDATE') {
          const b = state.boards.find((x) => x.id === row.id);
          if (b) {
            b.title = row.title;
            b.background = row.background || 'trello-gradient';
            b.starred = Boolean(row.starred);
            b.position = row.position ?? b.position;
            state.boards.sort((a, x) => a.position - x.position);
          }
        }
        renderAll();
      },

      onListChange(payload) {
        const { eventType, new: row, old } = payload;
        if (eventType === 'DELETE') {
          state.boards.forEach((b) => {
            b.lists = b.lists.filter((l) => l.id !== old.id);
          });
        } else if (eventType === 'INSERT') {
          const b = state.boards.find((x) => x.id === row.board_id);
          if (b && !b.lists.some((l) => l.id === row.id)) {
            b.lists.push({
              id: row.id,
              boardId: row.board_id,
              title: row.title,
              collapsed: Boolean(row.collapsed),
              position: row.position ?? 0,
            });
            b.lists.sort((a, x) => a.position - x.position);
          }
        } else if (eventType === 'UPDATE') {
          const b = state.boards.find((x) => x.id === row.board_id);
          const l = b?.lists.find((x) => x.id === row.id);
          if (l) {
            l.title = row.title;
            l.collapsed = Boolean(row.collapsed);
            l.position = row.position ?? l.position;
            b.lists.sort((a, x) => a.position - x.position);
          }
        }
        renderAll();
      },

      onCardChange(payload) {
        const { eventType, new: row, old } = payload;
        if (eventType === 'DELETE') {
          state.cards = state.cards.filter((c) => c.id !== old.id);
          if (activeCardId === old.id) closeCardDetailModal();
        } else {
          const mapped = S.mapCardFromDb(row);
          const idx = state.cards.findIndex((c) => c.id === mapped.id);
          if (idx === -1) {
            state.cards.push(mapped);
          } else {
            state.cards[idx] = mapped;
          }
          state.cards.sort((a, b) => a.position - b.position);
        }
        renderAll();
      },

      onLabelChange(payload) {
        const { eventType, new: row, old } = payload;
        if (eventType === 'DELETE') {
          state.labels = state.labels.filter((l) => l.id !== old.id);
        } else if (eventType === 'INSERT') {
          if (!state.labels.some((l) => l.id === row.id)) {
            state.labels.push({ id: row.id, name: row.name, color: row.color });
          }
        } else if (eventType === 'UPDATE') {
          const l = state.labels.find((x) => x.id === row.id);
          if (l) {
            l.name = row.name;
            l.color = row.color;
          }
        }
        renderAll();
      },
    });
  }

  /* --------------------------------------------------------------------------
     Async Cloud Mutation Helpers (Optimistic UI + Supabase Postgres)
     -------------------------------------------------------------------------- */

  async function dbRun(promise) {
    if (!sb || !currentUser) return;
    setSyncStatus('syncing', 'Syncing...');
    try {
      const res = await promise;
      if (res?.error) throw res.error;
      setSyncStatus('synced', 'Live Sync');
    } catch (err) {
      setSyncStatus('offline', 'Sync error');
      showToast(`Cloud sync error: ${err.message}`);
    }
  }

  function getActiveBoard() {
    let board = state.boards.find((b) => b.id === state.activeBoardId);
    if (!board && state.boards.length > 0) {
      board = state.boards[0];
      state.activeBoardId = board.id;
    }
    return board;
  }

  function showToast(msg) {
    clearTimeout(toastTimer);
    const toast = document.getElementById('toast');
    document.getElementById('toast-message').textContent = msg;
    toast.classList.remove('hidden');
    toastTimer = setTimeout(() => toast.classList.add('hidden'), 2600);
  }

  function closeAllPopovers(exceptId = null) {
    document.querySelectorAll('.popover-panel').forEach((panel) => {
      if (panel.id !== exceptId) panel.classList.add('hidden');
    });
  }

  function togglePopover(id) {
    const el = document.getElementById(id);
    const willOpen = el.classList.contains('hidden');
    closeAllPopovers();
    if (willOpen) el.classList.remove('hidden');
  }

  function cardMatchesFilters(card) {
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      const labelNames = card.labels
        .map((lid) => state.labels.find((l) => l.id === lid)?.name || '')
        .join(' ')
        .toLowerCase();
      const matchText =
        card.title.toLowerCase().includes(q) ||
        (card.description && card.description.toLowerCase().includes(q)) ||
        labelNames.includes(q);
      if (!matchText) return false;
    }

    if (activeLabelFilters.size > 0) {
      const hasLabel = card.labels.some((lid) => activeLabelFilters.has(lid));
      if (!hasLabel) return false;
    }

    if (activeDueFilter) {
      const status = S.getDueStatus(card.dueDate, card.completed);
      if (activeDueFilter === 'completed' && !card.completed) return false;
      if (activeDueFilter === 'incomplete' && card.completed) return false;
      if (activeDueFilter === 'overdue' && status?.type !== 'overdue') return false;
      if (activeDueFilter === 'soon' && status?.type !== 'soon') return false;
    }

    return true;
  }

  function updateFilterBadge() {
    const count = activeLabelFilters.size + (activeDueFilter ? 1 : 0);
    const badge = document.getElementById('active-filter-count');
    if (count > 0) {
      badge.textContent = String(count);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }

  /* --------------------------------------------------------------------------
     Master Render
     -------------------------------------------------------------------------- */

  function renderAll() {
    const board = getActiveBoard();
    if (!board) return;

    document.documentElement.setAttribute('data-theme', board.background || 'trello-gradient');
    document.body.classList.toggle('labels-expanded', Boolean(state.labelsExpanded));

    document.querySelectorAll('#bg-swatch-grid .bg-swatch').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.bg === board.background);
    });

    if (document.activeElement !== boardTitleInput) {
      boardTitleInput.value = board.title;
    }
    boardStarBtn.classList.toggle('is-starred', Boolean(board.starred));

    const isMobile = window.innerWidth <= 820;
    const showInboxDrawerBackdrop = isMobile && !state.inboxCollapsed && state.activeView === 'board';
    inboxMobileBackdrop.classList.toggle('hidden', !showInboxDrawerBackdrop);

    workspaceSplit.classList.toggle('inbox-collapsed', state.inboxCollapsed && state.activeView !== 'inbox');
    workspaceSplit.classList.toggle('inbox-focus', state.activeView === 'inbox');
    expandInboxBtn.classList.toggle('hidden', !state.inboxCollapsed || state.activeView === 'inbox');

    const isPlanner = state.activeView === 'planner';
    boardListsView.classList.toggle('hidden', isPlanner);
    plannerView.classList.toggle('hidden', !isPlanner);

    document.querySelectorAll('[data-view-switch]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.viewSwitch === (isPlanner ? 'planner' : 'board'));
    });
    document.querySelectorAll('.dock-btn[data-dock]').forEach((btn) => {
      const dockMode = btn.dataset.dock;
      if (dockMode === 'switcher') return;
      btn.classList.toggle('active', dockMode === state.activeView);
    });

    renderInbox();
    if (isPlanner) {
      renderPlanner();
    } else {
      renderBoardLists(board);
    }

    renderFilterPopover();
    renderNotifications();
    updateFilterBadge();

    if (activeCardId && !document.getElementById('card-detail-modal').classList.contains('hidden')) {
      populateCardDetailModal(activeCardId);
    }
  }

  /* --------------------------------------------------------------------------
     Inbox & Board Lists Rendering
     -------------------------------------------------------------------------- */

  function renderInbox() {
    let inboxCards = state.cards.filter((c) => c.containerId === 'inbox');

    if (state.inboxHideCompleted) {
      inboxCards = inboxCards.filter((c) => !c.completed);
    }

    if (state.inboxSort === 'newest') {
      inboxCards = [...inboxCards].sort((a, b) => b.createdAt - a.createdAt);
    } else if (state.inboxSort === 'oldest') {
      inboxCards = [...inboxCards].sort((a, b) => a.createdAt - b.createdAt);
    } else if (state.inboxSort === 'due') {
      inboxCards = [...inboxCards].sort((a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999'));
    } else if (state.inboxSort === 'alpha') {
      inboxCards = [...inboxCards].sort((a, b) => a.title.localeCompare(b.title));
    } else {
      inboxCards = [...inboxCards].sort((a, b) => a.position - b.position);
    }

    const visible = inboxCards.filter(cardMatchesFilters);
    inboxCountEl.textContent = String(inboxCards.length);
    inboxDropzone.innerHTML = '';

    if (visible.length === 0) {
      const hint = document.createElement('div');
      hint.className = 'empty-zone-hint';
      hint.textContent = inboxCards.length ? 'No matching cards' : 'Inbox is empty — capture ideas here';
      inboxDropzone.appendChild(hint);
    } else {
      visible.forEach((card) => inboxDropzone.appendChild(createCardElement(card)));
    }

    document.getElementById('inbox-toggle-completed').textContent = state.inboxHideCompleted
      ? 'Show completed cards'
      : 'Hide completed cards';
  }

  function renderBoardLists(board) {
    listsTrack.innerHTML = '';

    board.lists.forEach((list) => {
      const listEl = document.createElement('div');
      listEl.className = `board-list${list.collapsed ? ' is-collapsed' : ''}`;
      listEl.dataset.listId = list.id;

      if (list.collapsed) {
        listEl.addEventListener('click', (e) => {
          if (e.target.closest('button')) return;
          list.collapsed = false;
          renderAll();
          dbRun(sb.from('lists').update({ collapsed: false }).eq('id', list.id));
        });
      }

      const header = document.createElement('div');
      header.className = 'list-header';
      header.setAttribute('draggable', 'true');

      const titleWrap = document.createElement('div');
      titleWrap.className = 'list-title-wrap';

      const titleInput = document.createElement('input');
      titleInput.type = 'text';
      titleInput.className = 'list-title-input';
      titleInput.value = list.title;
      titleInput.maxLength = 50;
      titleInput.setAttribute('aria-label', `Rename list ${list.title}`);
      titleInput.addEventListener('mousedown', (e) => e.stopPropagation());
      titleInput.addEventListener('change', () => {
        const val = titleInput.value.trim();
        if (val) {
          list.title = val;
          renderAll();
          dbRun(sb.from('lists').update({ title: val }).eq('id', list.id));
        } else {
          titleInput.value = list.title;
        }
      });
      titleInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') titleInput.blur();
      });

      const listCardsAll = state.cards
        .filter((c) => c.containerId === list.id)
        .sort((a, b) => a.position - b.position);
      const listCardsVisible = listCardsAll.filter(cardMatchesFilters);

      const countSpan = document.createElement('span');
      countSpan.className = 'count-pill';
      countSpan.textContent = String(listCardsAll.length);

      titleWrap.appendChild(titleInput);
      titleWrap.appendChild(countSpan);

      const headerActions = document.createElement('div');
      headerActions.className = 'list-header-actions';

      const collapseBtn = document.createElement('button');
      collapseBtn.type = 'button';
      collapseBtn.className = 'subtle-icon-btn';
      collapseBtn.title = list.collapsed ? 'Expand list' : 'Collapse list';
      collapseBtn.setAttribute('aria-label', collapseBtn.title);
      collapseBtn.innerHTML = list.collapsed
        ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`
        : `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;
      collapseBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        list.collapsed = !list.collapsed;
        renderAll();
        dbRun(sb.from('lists').update({ collapsed: list.collapsed }).eq('id', list.id));
      });

      const menuBtn = document.createElement('button');
      menuBtn.type = 'button';
      menuBtn.className = 'subtle-icon-btn list-menu-btn';
      menuBtn.title = 'List actions';
      menuBtn.setAttribute('aria-label', 'List actions');
      menuBtn.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>`;
      menuBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openListActionsPopover(list.id, menuBtn);
      });

      headerActions.appendChild(collapseBtn);
      headerActions.appendChild(menuBtn);
      header.appendChild(titleWrap);
      header.appendChild(headerActions);

      const collapsedLabel = document.createElement('div');
      collapsedLabel.className = 'collapsed-list-label';
      collapsedLabel.textContent = `${list.title} (${listCardsAll.length})`;

      const cardsContainer = document.createElement('div');
      cardsContainer.className = 'list-cards card-dropzone';
      cardsContainer.dataset.container = list.id;
      cardsContainer.setAttribute('role', 'list');

      listCardsVisible.forEach((card) => {
        cardsContainer.appendChild(createCardElement(card));
      });

      const footer = document.createElement('div');
      footer.className = 'list-footer';

      const addTrigger = document.createElement('button');
      addTrigger.type = 'button';
      addTrigger.className = 'add-card-btn';
      addTrigger.innerHTML = `
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
        <span>Add a card</span>
      `;

      const composer = document.createElement('div');
      composer.className = 'inline-composer hidden';
      composer.innerHTML = `
        <textarea rows="2" placeholder="Enter a title for this card..." maxlength="160"></textarea>
        <div class="composer-actions">
          <button type="button" class="btn-primary-sm">Add card</button>
          <button type="button" class="btn-ghost-sm" aria-label="Cancel">&times;</button>
        </div>
      `;

      const textarea = composer.querySelector('textarea');
      const saveBtn = composer.querySelector('.btn-primary-sm');
      const cancelBtn = composer.querySelector('.btn-ghost-sm');

      const openComposer = () => {
        addTrigger.classList.add('hidden');
        composer.classList.remove('hidden');
        textarea.focus();
      };

      const closeComposer = () => {
        textarea.value = '';
        composer.classList.add('hidden');
        addTrigger.classList.remove('hidden');
      };

      const submitCard = () => {
        const title = textarea.value.trim();
        if (!title) return;
        createCard({ title, boardId: board.id, containerId: list.id });
        textarea.value = '';
        textarea.focus();
      };

      addTrigger.addEventListener('click', openComposer);
      saveBtn.addEventListener('click', submitCard);
      cancelBtn.addEventListener('click', closeComposer);
      textarea.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          submitCard();
        } else if (e.key === 'Escape') {
          closeComposer();
        }
      });

      footer.appendChild(addTrigger);
      footer.appendChild(composer);

      listEl.appendChild(header);
      listEl.appendChild(collapsedLabel);
      listEl.appendChild(cardsContainer);
      listEl.appendChild(footer);

      attachListDragHandlers(listEl, header, list.id);
      attachCardDropzoneHandlers(cardsContainer, list.id);

      listsTrack.appendChild(listEl);
    });
  }

  /* --------------------------------------------------------------------------
     Card Element Creation (with Desktop Drag & Mobile Touch Drag)
     -------------------------------------------------------------------------- */

  function createCardElement(card) {
    const el = document.createElement('article');
    el.className = `trello-card${card.completed ? ' is-completed' : ''}`;
    el.setAttribute('draggable', 'true');
    el.setAttribute('role', 'listitem');
    el.dataset.cardId = card.id;

    if (card.cover) {
      const cover = document.createElement('div');
      cover.className = 'card-cover-strip';
      cover.style.background = card.cover;
      el.appendChild(cover);
    }

    const inner = document.createElement('div');
    inner.className = 'card-inner';

    if (card.labels && card.labels.length > 0) {
      const labelsRow = document.createElement('div');
      labelsRow.className = 'card-labels-row';
      card.labels.forEach((lid) => {
        const lbl = state.labels.find((l) => l.id === lid);
        if (!lbl) return;
        const pill = document.createElement('span');
        pill.className = 'card-label-pill';
        pill.style.background = lbl.color;
        pill.title = lbl.name;
        pill.textContent = lbl.name;
        pill.addEventListener('click', (e) => {
          e.stopPropagation();
          state.labelsExpanded = !state.labelsExpanded;
          renderAll();
        });
        labelsRow.appendChild(pill);
      });
      inner.appendChild(labelsRow);
    }

    const titleRow = document.createElement('div');
    titleRow.className = 'card-title-row';

    const checkBtn = document.createElement('button');
    checkBtn.type = 'button';
    checkBtn.className = `complete-circle-sm${card.completed ? ' is-checked' : ''}`;
    checkBtn.title = card.completed ? 'Mark incomplete' : 'Mark complete';
    checkBtn.setAttribute('aria-label', checkBtn.title);
    checkBtn.innerHTML = `<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2"><polyline points="20 6 9 17 4 12"/></svg>`;
    checkBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleCardComplete(card.id);
    });

    const titleSpan = document.createElement('span');
    titleSpan.className = 'card-title-text';
    titleSpan.textContent = card.title;

    titleRow.appendChild(checkBtn);
    titleRow.appendChild(titleSpan);
    inner.appendChild(titleRow);

    const dueInfo = S.getDueStatus(card.dueDate, card.completed);
    const totalChk = card.checklist ? card.checklist.length : 0;
    const doneChk = card.checklist ? card.checklist.filter((i) => i.done).length : 0;
    const commentCount = card.activity ? card.activity.filter((a) => a.isComment).length : 0;
    const hasDesc = Boolean(card.description && card.description.trim());

    if (dueInfo || totalChk > 0 || commentCount > 0 || hasDesc) {
      const badges = document.createElement('div');
      badges.className = 'card-badges-row';

      if (dueInfo) {
        const dueBadge = document.createElement('span');
        const statusCls =
          dueInfo.type === 'overdue'
            ? 'due-overdue'
            : dueInfo.type === 'soon'
            ? 'due-soon'
            : dueInfo.type === 'done'
            ? 'due-done'
            : '';
        dueBadge.className = `card-badge ${statusCls}`;
        dueBadge.innerHTML = `
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
          <span>${dueInfo.label}</span>
        `;
        badges.appendChild(dueBadge);
      }

      if (hasDesc) {
        const descIcon = document.createElement('span');
        descIcon.className = 'card-badge';
        descIcon.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="15" y2="18"/></svg>`;
        badges.appendChild(descIcon);
      }

      if (totalChk > 0) {
        const chkBadge = document.createElement('span');
        chkBadge.className = `card-badge${doneChk === totalChk ? ' checklist-done' : ''}`;
        chkBadge.innerHTML = `
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>
          <span>${doneChk}/${totalChk}</span>
        `;
        badges.appendChild(chkBadge);
      }

      if (commentCount > 0) {
        const cmtBadge = document.createElement('span');
        cmtBadge.className = 'card-badge';
        cmtBadge.innerHTML = `
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
          <span>${commentCount}</span>
        `;
        badges.appendChild(cmtBadge);
      }

      inner.appendChild(badges);
    }

    el.appendChild(inner);
    el.addEventListener('click', () => openCardDetailModal(card.id));

    // Desktop HTML5 Drag
    el.addEventListener('dragstart', (e) => {
      e.stopPropagation();
      dragType = 'card';
      draggedCardId = card.id;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', card.id);
      requestAnimationFrame(() => el.classList.add('is-dragging'));
    });

    el.addEventListener('dragend', () => {
      dragType = null;
      draggedCardId = null;
      el.classList.remove('is-dragging');
      if (cardPlaceholder.parentElement) cardPlaceholder.remove();
    });

    // Mobile & Tablet Touchscreen Drag
    attachTouchCardDrag(el, card.id);

    return el;
  }

  function attachTouchCardDrag(el, cardId) {
    let touchActive = false;
    let touchGhost = null;
    let touchOffsetX = 0;
    let touchOffsetY = 0;
    let holdTimer = null;
    let startX = 0;
    let startY = 0;

    el.addEventListener(
      'touchstart',
      (e) => {
        if (e.target.closest('button')) return;
        const touch = e.touches[0];
        startX = touch.clientX;
        startY = touch.clientY;
        const rect = el.getBoundingClientRect();
        touchOffsetX = touch.clientX - rect.left;
        touchOffsetY = touch.clientY - rect.top;

        holdTimer = setTimeout(() => {
          touchActive = true;
          dragType = 'card';
          draggedCardId = cardId;
          el.classList.add('is-dragging');

          touchGhost = el.cloneNode(true);
          touchGhost.classList.remove('is-dragging');
          touchGhost.classList.add('touch-drag-ghost');
          touchGhost.style.width = `${rect.width}px`;
          touchGhost.style.left = `${touch.clientX - touchOffsetX}px`;
          touchGhost.style.top = `${touch.clientY - touchOffsetY}px`;
          document.body.appendChild(touchGhost);
        }, 170);
      },
      { passive: true }
    );

    el.addEventListener(
      'touchmove',
      (e) => {
        const touch = e.touches[0];
        if (!touchActive) {
          if (Math.hypot(touch.clientX - startX, touch.clientY - startY) > 10) {
            clearTimeout(holdTimer);
          }
          return;
        }
        e.preventDefault();

        if (touchGhost) {
          touchGhost.style.left = `${touch.clientX - touchOffsetX}px`;
          touchGhost.style.top = `${touch.clientY - touchOffsetY}px`;
        }

        // Auto-scroll horizontal board when dragging near screen edges
        if (touch.clientX > window.innerWidth - 48) {
          boardListsView.scrollLeft += 12;
        } else if (touch.clientX < 48) {
          boardListsView.scrollLeft -= 12;
        }

        const elemBelow = document.elementFromPoint(touch.clientX, touch.clientY);
        const zone = elemBelow ? elemBelow.closest('.card-dropzone') : null;
        if (zone) {
          const afterEl = getCardInsertBefore(zone, touch.clientY);
          if (afterEl) zone.insertBefore(cardPlaceholder, afterEl);
          else zone.appendChild(cardPlaceholder);
        } else if (cardPlaceholder.parentElement) {
          cardPlaceholder.remove();
        }
      },
      { passive: false }
    );

    const endTouch = (e) => {
      clearTimeout(holdTimer);
      if (!touchActive) return;
      const touch = e.changedTouches[0];
      if (touchGhost) {
        touchGhost.remove();
        touchGhost = null;
      }

      const elemBelow = document.elementFromPoint(touch.clientX, touch.clientY);
      const zone = elemBelow ? elemBelow.closest('.card-dropzone') : null;
      if (zone) {
        const targetContainer = zone.dataset.container;
        const afterEl = getCardInsertBefore(zone, touch.clientY);
        const beforeId = afterEl ? afterEl.dataset.cardId : null;
        if (cardPlaceholder.parentElement) cardPlaceholder.remove();
        moveCardToContainer(cardId, getActiveBoard().id, targetContainer, beforeId);
      } else if (cardPlaceholder.parentElement) {
        cardPlaceholder.remove();
      }

      touchActive = false;
      dragType = null;
      draggedCardId = null;
      el.classList.remove('is-dragging');
    };

    el.addEventListener('touchend', endTouch);
    el.addEventListener('touchcancel', endTouch);
  }

  /* --------------------------------------------------------------------------
     Desktop Dropzone & List Drag Handlers
     -------------------------------------------------------------------------- */

  function getCardInsertBefore(zone, clientY) {
    const cards = [...zone.querySelectorAll('.trello-card:not(.is-dragging)')];
    return cards.reduce(
      (closest, child) => {
        const box = child.getBoundingClientRect();
        const offset = clientY - box.top - box.height / 2;
        if (offset < 0 && offset > closest.offset) {
          return { offset, element: child };
        }
        return closest;
      },
      { offset: Number.NEGATIVE_INFINITY, element: null }
    ).element;
  }

  function attachCardDropzoneHandlers(zone, containerId) {
    zone.addEventListener('dragover', (e) => {
      if (dragType !== 'card' || !draggedCardId) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';

      const emptyHint = zone.querySelector('.empty-zone-hint');
      if (emptyHint) emptyHint.classList.add('hidden');

      const afterEl = getCardInsertBefore(zone, e.clientY);
      if (afterEl) zone.insertBefore(cardPlaceholder, afterEl);
      else zone.appendChild(cardPlaceholder);
    });

    zone.addEventListener('dragleave', (e) => {
      if (dragType !== 'card') return;
      if (!zone.contains(e.relatedTarget)) {
        if (cardPlaceholder.parentElement === zone) cardPlaceholder.remove();
        const emptyHint = zone.querySelector('.empty-zone-hint');
        if (emptyHint) emptyHint.classList.remove('hidden');
      }
    });

    zone.addEventListener('drop', (e) => {
      if (dragType !== 'card') return;
      e.preventDefault();
      e.stopPropagation();

      const cardId = draggedCardId || e.dataTransfer.getData('text/plain');
      if (!cardId) return;

      const afterEl = getCardInsertBefore(zone, e.clientY);
      const beforeId = afterEl ? afterEl.dataset.cardId : null;
      if (cardPlaceholder.parentElement) cardPlaceholder.remove();

      moveCardToContainer(cardId, getActiveBoard().id, containerId, beforeId);
    });
  }

  function getListInsertBefore(clientX) {
    const lists = [...listsTrack.querySelectorAll('.board-list:not(.is-list-dragging)')];
    return lists.reduce(
      (closest, child) => {
        const box = child.getBoundingClientRect();
        const offset = clientX - box.left - box.width / 2;
        if (offset < 0 && offset > closest.offset) {
          return { offset, element: child };
        }
        return closest;
      },
      { offset: Number.NEGATIVE_INFINITY, element: null }
    ).element;
  }

  function attachListDragHandlers(listEl, headerEl, listId) {
    headerEl.addEventListener('dragstart', (e) => {
      if (e.target.closest('input') || e.target.closest('button')) {
        e.preventDefault();
        return;
      }
      dragType = 'list';
      draggedListId = listId;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', listId);
      requestAnimationFrame(() => listEl.classList.add('is-list-dragging'));
    });

    headerEl.addEventListener('dragend', () => {
      dragType = null;
      draggedListId = null;
      listEl.classList.remove('is-list-dragging');
      if (listPlaceholder.parentElement) listPlaceholder.remove();
    });
  }

  listsTrack.addEventListener('dragover', (e) => {
    if (dragType !== 'list' || !draggedListId) return;
    e.preventDefault();
    const afterList = getListInsertBefore(e.clientX);
    if (afterList) listsTrack.insertBefore(listPlaceholder, afterList);
    else listsTrack.appendChild(listPlaceholder);
  });

  listsTrack.addEventListener('drop', (e) => {
    if (dragType !== 'list' || !draggedListId) return;
    e.preventDefault();
    const board = getActiveBoard();
    const afterList = getListInsertBefore(e.clientX);
    const beforeListId = afterList ? afterList.dataset.listId : null;
    if (listPlaceholder.parentElement) listPlaceholder.remove();

    const fromIdx = board.lists.findIndex((l) => l.id === draggedListId);
    if (fromIdx === -1) return;
    const [movedList] = board.lists.splice(fromIdx, 1);

    if (beforeListId) {
      const toIdx = board.lists.findIndex((l) => l.id === beforeListId);
      if (toIdx !== -1) board.lists.splice(toIdx, 0, movedList);
      else board.lists.push(movedList);
    } else {
      board.lists.push(movedList);
    }

    // Recompute list positions and persist to Supabase
    const updates = board.lists.map((l, i) => {
      l.position = i;
      return sb.from('lists').update({ position: i }).eq('id', l.id);
    });
    renderAll();
    dbRun(Promise.all(updates).then((arr) => arr.find((r) => r.error) || { error: null }));
  });

  /* --------------------------------------------------------------------------
     Card Mutations (Synced to Supabase)
     -------------------------------------------------------------------------- */

  function computePositionForDrop(containerId, beforeCardId, movedCardId) {
    const siblings = state.cards
      .filter((c) => c.containerId === containerId && c.id !== movedCardId)
      .sort((a, b) => a.position - b.position);

    if (!beforeCardId) {
      const last = siblings[siblings.length - 1];
      return last ? last.position + 1000 : 1000;
    }

    const afterIdx = siblings.findIndex((c) => c.id === beforeCardId);
    if (afterIdx === -1) {
      const last = siblings[siblings.length - 1];
      return last ? last.position + 1000 : 1000;
    }
    const nextPos = siblings[afterIdx].position;
    const prevPos = afterIdx > 0 ? siblings[afterIdx - 1].position : nextPos - 2000;
    return (prevPos + nextPos) / 2;
  }

  function createCard({ title, boardId, containerId, dueDate = '' }) {
    const targetContainer = containerId || 'inbox';
    const position = computePositionForDrop(targetContainer, null, null);
    const card = {
      id: S.uid(),
      boardId: boardId || getActiveBoard().id,
      containerId: targetContainer,
      title: title.trim(),
      description: '',
      completed: false,
      cover: '',
      labels: [],
      dueDate: dueDate || '',
      checklist: [],
      activity: [
        {
          id: S.uid(),
          text: `Added card to ${getContainerName(boardId, targetContainer)}`,
          time: Date.now(),
          isComment: false,
        },
      ],
      position,
      createdAt: Date.now(),
    };

    state.cards.push(card);
    renderAll();
    dbRun(sb.from('cards').insert(S.mapCardToDb(card, currentUser.id)));
    return card;
  }

  function getContainerName(boardId, containerId) {
    if (containerId === 'inbox') return 'Inbox';
    const b = state.boards.find((x) => x.id === boardId);
    const l = b?.lists.find((x) => x.id === containerId);
    return l ? l.title : 'Board';
  }

  function moveCardToContainer(cardId, targetBoardId, targetContainerId, beforeCardId = null) {
    const card = state.cards.find((c) => c.id === cardId);
    if (!card) return;

    const prevContainer = card.containerId;
    card.boardId = targetBoardId;
    card.containerId = targetContainerId;
    card.position = computePositionForDrop(targetContainerId, beforeCardId, cardId);

    if (prevContainer !== targetContainerId) {
      card.activity = card.activity || [];
      card.activity.unshift({
        id: S.uid(),
        text: `Moved card to ${getContainerName(targetBoardId, targetContainerId)}`,
        time: Date.now(),
        isComment: false,
      });
    }

    state.cards.sort((a, b) => a.position - b.position);
    renderAll();

    dbRun(
      sb
        .from('cards')
        .update({
          board_id: card.boardId,
          list_id: card.containerId === 'inbox' ? null : card.containerId,
          position: card.position,
          activity: card.activity,
        })
        .eq('id', card.id)
    );
  }

  function toggleCardComplete(cardId) {
    const card = state.cards.find((c) => c.id === cardId);
    if (!card) return;
    card.completed = !card.completed;
    card.activity = card.activity || [];
    card.activity.unshift({
      id: S.uid(),
      text: card.completed ? 'Marked card complete' : 'Marked card incomplete',
      time: Date.now(),
      isComment: false,
    });
    renderAll();
    dbRun(
      sb
        .from('cards')
        .update({ completed: card.completed, activity: card.activity })
        .eq('id', card.id)
    );
  }

  function syncCardFields(card, fields) {
    renderAll();
    dbRun(sb.from('cards').update(fields).eq('id', card.id));
  }

  /* --------------------------------------------------------------------------
     Planner View
     -------------------------------------------------------------------------- */

  function renderPlanner() {
    const board = getActiveBoard();
    const today = new Date();
    const startOfWeek = new Date(today);
    startOfWeek.setDate(today.getDate() - today.getDay() + plannerWeekOffset * 7);

    const endOfWeek = new Date(startOfWeek);
    endOfWeek.setDate(startOfWeek.getDate() + 6);

    plannerRangeLabel.textContent = `${startOfWeek.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
    })} – ${endOfWeek.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`;

    plannerGrid.innerHTML = '';
    const todayIso = S.offsetDate(0);

    for (let i = 0; i < 7; i++) {
      const d = new Date(startOfWeek);
      d.setDate(startOfWeek.getDate() + i);
      const iso = d.toISOString().split('T')[0];

      const col = document.createElement('div');
      col.className = `planner-day-col${iso === todayIso ? ' is-today' : ''}`;

      const header = document.createElement('div');
      header.className = 'planner-day-header';
      header.innerHTML = `<span class="planner-day-title">${d.toLocaleDateString(undefined, {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
      })}</span>`;

      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'subtle-icon-btn';
      addBtn.title = `Schedule card for ${iso}`;
      addBtn.textContent = '+';
      addBtn.addEventListener('click', () => openQuickCreateModal('card', iso));
      header.appendChild(addBtn);

      const cardsWrap = document.createElement('div');
      cardsWrap.className = 'planner-day-cards';

      const dayCards = state.cards.filter(
        (c) => (c.boardId === board.id || c.containerId === 'inbox') && c.dueDate === iso && cardMatchesFilters(c)
      );

      if (dayCards.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-zone-hint';
        empty.textContent = 'No cards due';
        cardsWrap.appendChild(empty);
      } else {
        dayCards.forEach((card) => cardsWrap.appendChild(createCardElement(card)));
      }

      col.appendChild(header);
      col.appendChild(cardsWrap);
      plannerGrid.appendChild(col);
    }

    const unscheduledCol = document.createElement('div');
    unscheduledCol.className = 'planner-day-col';
    unscheduledCol.innerHTML = `<div class="planner-day-header"><span class="planner-day-title">Unscheduled</span></div>`;
    const unschedWrap = document.createElement('div');
    unschedWrap.className = 'planner-day-cards';

    state.cards
      .filter((c) => (c.boardId === board.id || c.containerId === 'inbox') && !c.dueDate && cardMatchesFilters(c))
      .forEach((c) => unschedWrap.appendChild(createCardElement(c)));

    unscheduledCol.appendChild(unschedWrap);
    plannerGrid.appendChild(unscheduledCol);
  }

  /* --------------------------------------------------------------------------
     Rich Card Detail Modal
     -------------------------------------------------------------------------- */

  function openCardDetailModal(cardId) {
    activeCardId = cardId;
    populateCardDetailModal(cardId);
    document.getElementById('card-detail-modal').classList.remove('hidden');
  }

  function closeCardDetailModal() {
    document.getElementById('card-detail-modal').classList.add('hidden');
    activeCardId = null;
    closeAllPopovers();
  }

  function populateCardDetailModal(cardId) {
    const card = state.cards.find((c) => c.id === cardId);
    if (!card) {
      closeCardDetailModal();
      return;
    }

    const coverEl = document.getElementById('detail-cover');
    if (card.cover) {
      coverEl.style.background = card.cover;
      coverEl.classList.remove('hidden');
    } else {
      coverEl.classList.add('hidden');
    }

    document.getElementById('detail-complete-toggle').classList.toggle('is-checked', Boolean(card.completed));

    const titleInput = document.getElementById('detail-card-title');
    if (document.activeElement !== titleInput) titleInput.value = card.title;
    document.getElementById('detail-location-text').textContent = `in ${getContainerName(card.boardId, card.containerId)}`;

    const labelsWrap = document.getElementById('detail-labels-list');
    labelsWrap.innerHTML = '';
    if (card.labels.length === 0) {
      labelsWrap.innerHTML = `<span style="font-size:0.8rem;opacity:0.6">None</span>`;
    } else {
      card.labels.forEach((lid) => {
        const lbl = state.labels.find((l) => l.id === lid);
        if (!lbl) return;
        const chip = document.createElement('span');
        chip.className = 'detail-label-chip';
        chip.style.background = lbl.color;
        chip.textContent = lbl.name;
        labelsWrap.appendChild(chip);
      });
    }

    const dueInput = document.getElementById('detail-due-input');
    const dueStatusEl = document.getElementById('detail-due-status');
    const clearDueBtn = document.getElementById('detail-clear-due');
    dueInput.value = card.dueDate || '';
    const dueInfo = S.getDueStatus(card.dueDate, card.completed);
    if (dueInfo) {
      dueStatusEl.className = `due-pill ${
        dueInfo.type === 'overdue'
          ? 'due-overdue'
          : dueInfo.type === 'soon'
          ? 'due-soon'
          : dueInfo.type === 'done'
          ? 'due-done'
          : ''
      }`;
      dueStatusEl.textContent =
        dueInfo.type === 'overdue'
          ? 'Overdue'
          : dueInfo.type === 'soon'
          ? 'Due Soon'
          : dueInfo.type === 'done'
          ? 'Completed'
          : dueInfo.label;
      dueStatusEl.classList.remove('hidden');
      clearDueBtn.classList.remove('hidden');
    } else {
      dueStatusEl.classList.add('hidden');
      clearDueBtn.classList.add('hidden');
    }

    const descInput = document.getElementById('detail-desc-input');
    const descPreview = document.getElementById('detail-desc-preview');
    if (document.activeElement !== descInput) descInput.value = card.description || '';
    descPreview.innerHTML = S.renderSimpleMarkdown(card.description);

    const itemsList = document.getElementById('detail-checklist-items');
    itemsList.innerHTML = '';
    const total = card.checklist.length;
    const done = card.checklist.filter((i) => i.done).length;
    const pct = total === 0 ? 0 : Math.round((done / total) * 100);

    document.getElementById('detail-checklist-pct').textContent = total ? `${done}/${total} (${pct}%)` : '';
    const fillEl = document.getElementById('detail-checklist-fill');
    fillEl.style.width = `${pct}%`;
    fillEl.classList.toggle('is-complete', total > 0 && done === total);

    card.checklist.forEach((item) => {
      const li = document.createElement('li');
      li.className = `checklist-item${item.done ? ' is-done' : ''}`;

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = item.done;
      cb.addEventListener('change', () => {
        item.done = cb.checked;
        syncCardFields(card, { checklist: card.checklist });
      });

      const span = document.createElement('span');
      span.textContent = item.text;

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-ghost-sm';
      delBtn.innerHTML = '&times;';
      delBtn.addEventListener('click', () => {
        card.checklist = card.checklist.filter((i) => i.id !== item.id);
        syncCardFields(card, { checklist: card.checklist });
      });

      li.appendChild(cb);
      li.appendChild(span);
      li.appendChild(delBtn);
      itemsList.appendChild(li);
    });

    const logEl = document.getElementById('detail-activity-log');
    logEl.innerHTML = '';
    (card.activity || []).forEach((entry) => {
      const li = document.createElement('li');
      li.className = 'activity-entry';
      li.innerHTML = `
        <span class="avatar-badge sm">${document.getElementById('user-initials').textContent}</span>
        <div class="activity-content">
          <strong>You</strong>
          <span class="activity-time">${S.formatTimestamp(entry.time)}</span>
          ${
            entry.isComment
              ? `<div class="activity-bubble">${entry.text.replace(/</g, '&lt;')}</div>`
              : `<div style="opacity:0.8">${entry.text.replace(/</g, '&lt;')}</div>`
          }
        </div>
      `;
      logEl.appendChild(li);
    });

    renderLabelPicker(card);
    renderCoverSwatches(card);
    renderMoveDestinations(card);
  }

  function renderLabelPicker(card) {
    const pickerList = document.getElementById('label-picker-list');
    pickerList.innerHTML = '';
    state.labels.forEach((lbl) => {
      const active = card.labels.includes(lbl.id);
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'label-picker-row';
      row.style.background = lbl.color;
      row.innerHTML = `<span>${lbl.name}</span><span style="margin-left:auto">${active ? '✓' : ''}</span>`;
      row.addEventListener('click', () => {
        if (active) card.labels = card.labels.filter((id) => id !== lbl.id);
        else card.labels.push(lbl.id);
        syncCardFields(card, { labels: card.labels });
      });
      pickerList.appendChild(row);
    });

    const colorsWrap = document.getElementById('custom-label-colors');
    colorsWrap.innerHTML = '';
    S.LABEL_COLORS.forEach((color) => {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = `color-dot-btn${color === selectedCustomLabelColor ? ' active' : ''}`;
      dot.style.background = color;
      dot.addEventListener('click', () => {
        selectedCustomLabelColor = color;
        renderLabelPicker(card);
      });
      colorsWrap.appendChild(dot);
    });
  }

  function renderCoverSwatches(card) {
    const wrap = document.getElementById('cover-swatches');
    wrap.innerHTML = '';
    S.COVER_PRESETS.forEach((preset) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cover-swatch-btn';
      btn.style.background = preset;
      btn.addEventListener('click', () => {
        card.cover = preset;
        syncCardFields(card, { cover: preset });
      });
      wrap.appendChild(btn);
    });
  }

  function renderMoveDestinations(card) {
    const select = document.getElementById('move-dest-select');
    select.innerHTML = '';

    const inboxOpt = document.createElement('option');
    inboxOpt.value = `${getActiveBoard().id}::inbox`;
    inboxOpt.textContent = 'Inbox';
    if (card.containerId === 'inbox') inboxOpt.selected = true;
    select.appendChild(inboxOpt);

    state.boards.forEach((b) => {
      const group = document.createElement('optgroup');
      group.label = b.title;
      b.lists.forEach((l) => {
        const opt = document.createElement('option');
        opt.value = `${b.id}::${l.id}`;
        opt.textContent = l.title;
        if (card.boardId === b.id && card.containerId === l.id) opt.selected = true;
        group.appendChild(opt);
      });
      select.appendChild(group);
    });
  }

  /* --------------------------------------------------------------------------
     Popovers, Switcher & Quick Create
     -------------------------------------------------------------------------- */

  function openListActionsPopover(listId, anchorEl) {
    activeListMenuId = listId;
    const popover = document.getElementById('list-actions-popover');
    const rect = anchorEl.getBoundingClientRect();
    popover.style.position = 'fixed';
    popover.style.top = `${rect.bottom + 6}px`;
    popover.style.left = `${Math.min(rect.left, window.innerWidth - 290)}px`;
    popover.style.right = 'auto';
    closeAllPopovers('list-actions-popover');
    popover.classList.toggle('hidden');
  }

  function renderFilterPopover() {
    const labelsWrap = document.getElementById('filter-labels-list');
    labelsWrap.innerHTML = '';
    state.labels.forEach((lbl) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `filter-label-chip${activeLabelFilters.has(lbl.id) ? ' active' : ''}`;
      btn.innerHTML = `<span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${lbl.color};margin-right:6px;"></span>${lbl.name}`;
      btn.addEventListener('click', () => {
        if (activeLabelFilters.has(lbl.id)) activeLabelFilters.delete(lbl.id);
        else activeLabelFilters.add(lbl.id);
        renderAll();
      });
      labelsWrap.appendChild(btn);
    });

    document.querySelectorAll('[data-due-filter]').forEach((btn) => {
      btn.classList.toggle('active', activeDueFilter === btn.dataset.dueFilter);
    });
  }

  function renderNotifications() {
    const unreadCount = state.notifications.filter((n) => !n.read).length;
    document.getElementById('notif-dot').classList.toggle('hidden', unreadCount === 0);

    const listEl = document.getElementById('notifications-list');
    listEl.innerHTML = '';
    state.notifications.forEach((n) => {
      const div = document.createElement('div');
      div.className = 'notif-item';
      div.style.opacity = n.read ? '0.65' : '1';
      div.innerHTML = `<strong>${n.text}</strong><small>${n.time}</small>`;
      listEl.appendChild(div);
    });
  }

  function openBoardSwitcher() {
    renderBoardSwitcherGrid();
    document.getElementById('board-switcher-modal').classList.remove('hidden');
    document.getElementById('switcher-search-input').focus();
  }

  function renderBoardSwitcherGrid() {
    const q = document.getElementById('switcher-search-input').value.trim().toLowerCase();
    const grid = document.getElementById('boards-grid');
    grid.innerHTML = '';

    const sortedBoards = [...state.boards].sort((a, b) => Number(b.starred) - Number(a.starred));
    sortedBoards
      .filter((b) => !q || b.title.toLowerCase().includes(q))
      .forEach((board) => {
        const tile = document.createElement('div');
        tile.className = `board-tile swatch-${board.background}${board.id === state.activeBoardId ? ' is-active' : ''}`;
        if (board.background === 'neumorphic-light') tile.style.color = '#1e293b';
        tile.style.cursor = 'pointer';
        tile.innerHTML = `
          <div class="board-tile-title">${board.starred ? '★ ' : ''}${board.title}</div>
          <div class="board-tile-meta"><span>${board.lists.length} lists</span></div>
        `;

        if (state.boards.length > 1) {
          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'board-tile-delete';
          delBtn.textContent = 'Delete';
          delBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            state.boards = state.boards.filter((b) => b.id !== board.id);
            state.cards = state.cards.filter((c) => c.boardId !== board.id);
            if (state.activeBoardId === board.id) state.activeBoardId = state.boards[0].id;
            renderAll();
            renderBoardSwitcherGrid();
            dbRun(sb.from('boards').delete().eq('id', board.id));
            showToast(`Deleted "${board.title}"`);
          });
          tile.querySelector('.board-tile-meta').appendChild(delBtn);
        }

        tile.addEventListener('click', () => {
          state.activeBoardId = board.id;
          state.activeView = 'board';
          document.getElementById('board-switcher-modal').classList.add('hidden');
          renderAll();
        });

        grid.appendChild(tile);
      });
  }

  function openQuickCreateModal(tab = 'card', presetDue = '') {
    const modal = document.getElementById('quick-create-modal');
    const cardTabBtn = document.querySelector('[data-create-tab="card"]');
    const boardTabBtn = document.querySelector('[data-create-tab="board"]');
    const cardForm = document.getElementById('quick-create-card-form');
    const boardForm = document.getElementById('quick-create-board-form');

    const destSelect = document.getElementById('qc-card-dest');
    destSelect.innerHTML = `<option value="inbox">Inbox</option>`;
    getActiveBoard()?.lists.forEach((l) => {
      const opt = document.createElement('option');
      opt.value = l.id;
      opt.textContent = l.title;
      destSelect.appendChild(opt);
    });

    document.getElementById('qc-card-due').value = presetDue;

    const showBoard = tab === 'board';
    cardTabBtn.classList.toggle('active', !showBoard);
    boardTabBtn.classList.toggle('active', showBoard);
    cardForm.classList.toggle('hidden', showBoard);
    boardForm.classList.toggle('hidden', !showBoard);

    modal.classList.remove('hidden');
    requestAnimationFrame(() => {
      document.getElementById(showBoard ? 'qc-board-title' : 'qc-card-title').focus();
    });
  }

  /* --------------------------------------------------------------------------
     Wire Auth, Workspace, Modal & PWA Events
     -------------------------------------------------------------------------- */

  function initEvents() {
    // Auth Screen Events
    document.querySelectorAll('[data-auth-mode]').forEach((tab) => {
      tab.addEventListener('click', () => {
        authMode = tab.dataset.authMode;
        document.querySelectorAll('[data-auth-mode]').forEach((t) => t.classList.remove('active'));
        tab.classList.add('active');
        authSubmitBtn.textContent = authMode === 'signin' ? 'Log In' : 'Create Account';
        clearAuthAlert();
      });
    });

    document.getElementById('auth-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!sb) {
        showAuthAlert('Supabase client is not initialized. Please refresh the page.');
        return;
      }
      clearAuthAlert();
      const email = document.getElementById('auth-email').value.trim();
      const password = document.getElementById('auth-password').value;
      authSubmitBtn.disabled = true;
      authSubmitBtn.textContent = authMode === 'signin' ? 'Logging in...' : 'Creating account...';

      try {
        if (authMode === 'signin') {
          const { data, error } = await sb.auth.signInWithPassword({ email, password });
          if (error) throw error;
          if (data?.session?.user) {
            await handleSignedIn(data.session.user);
          }
        } else {
          const { data, error } = await sb.auth.signUp({
            email,
            password,
            options: { emailRedirectTo: window.location.origin + window.location.pathname },
          });
          if (error) throw error;

          if (data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
            showAuthAlert('An account with this email already exists. Switch to Log In.');
          } else if (data?.session?.user) {
            await handleSignedIn(data.session.user);
          } else {
            showAuthAlert('Account created! Check your email inbox to confirm your email, then log in.', true);
          }
        }
      } catch (err) {
        showAuthAlert(err.message || 'Authentication failed');
      } finally {
        if (!currentUser) {
          authSubmitBtn.disabled = false;
          authSubmitBtn.textContent = authMode === 'signin' ? 'Log In' : 'Create Account';
        }
      }
    });

    document.getElementById('google-oauth-btn').addEventListener('click', async () => {
      if (!sb) {
        showAuthAlert('Supabase client is not initialized. Please refresh the page.');
        return;
      }
      clearAuthAlert();

      // Preflight check so we show a friendly message instead of redirecting to raw JSON if Google is disabled
      const { url, anonKey } = resolveSupabaseCredentials();
      try {
        const res = await fetch(`${url.replace(/\/$/, '')}/auth/v1/settings`, {
          headers: { apikey: anonKey },
        });
        if (res.ok) {
          const settings = await res.json();
          if (settings?.external && settings.external.google === false) {
            showAuthAlert(
              'Google Sign-In is not enabled in your Supabase project yet. Enable Google under Authentication → Providers in Supabase Dashboard, or sign up with Email & Password.'
            );
            return;
          }
        }
      } catch {
        // Proceed to OAuth redirect if preflight fails
      }

      const { error } = await sb.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: window.location.origin + window.location.pathname },
      });
      if (error) showAuthAlert(error.message);
    });

    // Account Popover & Sign Out
    document.getElementById('user-avatar-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      togglePopover('account-popover');
    });

    document.getElementById('sign-out-btn').addEventListener('click', async () => {
      closeAllPopovers();
      if (sb) await sb.auth.signOut();
    });

    // PWA Install Prompt
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      document.getElementById('pwa-install-btn').classList.remove('hidden');
    });

    document.getElementById('pwa-install-btn').addEventListener('click', async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      document.getElementById('pwa-install-btn').classList.add('hidden');
      closeAllPopovers();
    });

    // Inbox Dropzone
    attachCardDropzoneHandlers(inboxDropzone, 'inbox');
    inboxMobileBackdrop.addEventListener('click', () => {
      state.inboxCollapsed = true;
      renderAll();
    });

    // Global Search
    globalSearchInput.addEventListener('input', (e) => {
      searchQuery = e.target.value.trim();
      renderAll();
    });

    // Top Navbar
    document.getElementById('app-launcher-btn').addEventListener('click', openBoardSwitcher);
    document.getElementById('nav-brand-btn').addEventListener('click', (e) => {
      e.preventDefault();
      state.activeView = 'board';
      renderAll();
    });
    document.getElementById('top-create-btn').addEventListener('click', () => openQuickCreateModal('card'));
    document.getElementById('notifications-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      togglePopover('notifications-popover');
    });
    document.getElementById('mark-notifs-read').addEventListener('click', () => {
      state.notifications.forEach((n) => (n.read = true));
      renderAll();
    });
    document.getElementById('help-btn').addEventListener('click', () => {
      document.getElementById('help-modal').classList.remove('hidden');
    });

    // Inbox Inline Composer & Actions
    const inboxTrigger = document.getElementById('inbox-add-trigger');
    const inboxForm = document.getElementById('inbox-inline-form');
    const inboxInput = document.getElementById('inbox-card-input');

    const closeInboxComposer = () => {
      inboxInput.value = '';
      inboxForm.classList.add('hidden');
      inboxTrigger.classList.remove('hidden');
    };

    inboxTrigger.addEventListener('click', () => {
      inboxTrigger.classList.add('hidden');
      inboxForm.classList.remove('hidden');
      inboxInput.focus();
    });

    document.getElementById('inbox-save-card').addEventListener('click', () => {
      const val = inboxInput.value.trim();
      if (!val) return;
      createCard({ title: val, boardId: getActiveBoard().id, containerId: 'inbox' });
      inboxInput.value = '';
      inboxInput.focus();
    });

    document.getElementById('inbox-cancel-card').addEventListener('click', closeInboxComposer);
    inboxInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        document.getElementById('inbox-save-card').click();
      } else if (e.key === 'Escape') {
        closeInboxComposer();
      }
    });

    document.getElementById('collapse-inbox-btn').addEventListener('click', () => {
      state.inboxCollapsed = true;
      if (state.activeView === 'inbox') state.activeView = 'board';
      renderAll();
    });

    expandInboxBtn.addEventListener('click', () => {
      state.inboxCollapsed = false;
      renderAll();
    });

    document.getElementById('inbox-menu-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      togglePopover('inbox-menu-popover');
    });

    document.querySelectorAll('[data-inbox-sort]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.inboxSort = btn.dataset.inboxSort;
        closeAllPopovers();
        renderAll();
      });
    });

    document.getElementById('inbox-toggle-completed').addEventListener('click', () => {
      state.inboxHideCompleted = !state.inboxHideCompleted;
      closeAllPopovers();
      renderAll();
    });

    document.getElementById('inbox-clear-completed').addEventListener('click', () => {
      const toDelete = state.cards.filter((c) => c.containerId === 'inbox' && c.completed).map((c) => c.id);
      state.cards = state.cards.filter((c) => !(c.containerId === 'inbox' && c.completed));
      closeAllPopovers();
      renderAll();
      if (toDelete.length) dbRun(sb.from('cards').delete().in('id', toDelete));
    });

    // Board Sub-Header
    boardTitleInput.addEventListener('change', () => {
      const board = getActiveBoard();
      const val = boardTitleInput.value.trim();
      if (board && val) {
        board.title = val;
        renderAll();
        dbRun(sb.from('boards').update({ title: val }).eq('id', board.id));
      } else if (board) {
        boardTitleInput.value = board.title;
      }
    });

    boardStarBtn.addEventListener('click', () => {
      const board = getActiveBoard();
      if (!board) return;
      board.starred = !board.starred;
      renderAll();
      dbRun(sb.from('boards').update({ starred: board.starred }).eq('id', board.id));
    });

    document.querySelectorAll('[data-view-switch]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeView = btn.dataset.viewSwitch;
        renderAll();
      });
    });

    document.getElementById('filter-cards-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      togglePopover('filter-popover');
    });

    document.querySelectorAll('[data-due-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.dueFilter;
        activeDueFilter = activeDueFilter === val ? null : val;
        renderAll();
      });
    });

    document.getElementById('clear-all-filters').addEventListener('click', () => {
      activeLabelFilters.clear();
      activeDueFilter = null;
      searchQuery = '';
      globalSearchInput.value = '';
      renderAll();
    });

    document.getElementById('automation-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      togglePopover('automation-popover');
    });

    document.getElementById('auto-move-done').addEventListener('click', () => {
      const board = getActiveBoard();
      let doneList = board.lists.find((l) => /done|completed/i.test(l.title));
      if (!doneList) {
        doneList = { id: S.uid(), boardId: board.id, title: 'Completed', collapsed: false, position: board.lists.length };
        board.lists.push(doneList);
        dbRun(
          sb.from('lists').insert({
            id: doneList.id,
            user_id: currentUser.id,
            board_id: board.id,
            title: doneList.title,
            collapsed: false,
            position: doneList.position,
          })
        );
      }
      const movedIds = [];
      state.cards.forEach((c) => {
        if (c.boardId === board.id && c.completed && c.containerId !== doneList.id) {
          c.containerId = doneList.id;
          movedIds.push(c.id);
        }
      });
      closeAllPopovers();
      renderAll();
      if (movedIds.length) dbRun(sb.from('cards').update({ list_id: doneList.id }).in('id', movedIds));
      showToast(`Moved completed cards to "${doneList.title}"`);
    });

    document.getElementById('auto-sort-due').addEventListener('click', () => {
      state.cards.sort((a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999'));
      const updates = state.cards.map((c, idx) => {
        c.position = (idx + 1) * 1000;
        return sb.from('cards').update({ position: c.position }).eq('id', c.id);
      });
      closeAllPopovers();
      renderAll();
      dbRun(Promise.all(updates).then((arr) => arr.find((r) => r.error) || { error: null }));
      showToast('Sorted lists by due date');
    });

    document.getElementById('auto-expand-labels').addEventListener('click', () => {
      state.labelsExpanded = !state.labelsExpanded;
      closeAllPopovers();
      renderAll();
    });

    document.getElementById('bg-picker-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      togglePopover('bg-picker-popover');
    });

    document.querySelectorAll('#bg-swatch-grid .bg-swatch').forEach((btn) => {
      btn.addEventListener('click', () => {
        const board = getActiveBoard();
        board.background = btn.dataset.bg;
        closeAllPopovers();
        renderAll();
        dbRun(sb.from('boards').update({ background: board.background }).eq('id', board.id));
      });
    });

    // Add Another List
    const addListTrigger = document.getElementById('add-list-trigger');
    const addListForm = document.getElementById('add-list-form');
    const newListInput = document.getElementById('new-list-title-input');

    const closeNewListForm = () => {
      newListInput.value = '';
      addListForm.classList.add('hidden');
      addListTrigger.classList.remove('hidden');
    };

    addListTrigger.addEventListener('click', () => {
      addListTrigger.classList.add('hidden');
      addListForm.classList.remove('hidden');
      newListInput.focus();
    });

    document.getElementById('save-new-list-btn').addEventListener('click', () => {
      const title = newListInput.value.trim();
      const board = getActiveBoard();
      if (!title || !board) return;
      const newList = {
        id: S.uid(),
        boardId: board.id,
        title,
        collapsed: false,
        position: board.lists.length,
      };
      board.lists.push(newList);
      closeNewListForm();
      renderAll();
      dbRun(
        sb.from('lists').insert({
          id: newList.id,
          user_id: currentUser.id,
          board_id: board.id,
          title,
          collapsed: false,
          position: newList.position,
        })
      );
    });

    document.getElementById('cancel-new-list-btn').addEventListener('click', closeNewListForm);
    newListInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') document.getElementById('save-new-list-btn').click();
      else if (e.key === 'Escape') closeNewListForm();
    });

    // List Actions Popover
    document.querySelectorAll('[data-list-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const board = getActiveBoard();
        const list = board?.lists.find((l) => l.id === activeListMenuId);
        closeAllPopovers();
        if (!list) return;

        const action = btn.dataset.listAction;
        if (action === 'add-card') {
          listsTrack.querySelector(`[data-list-id="${list.id}"] .add-card-btn`)?.click();
        } else if (action === 'rename') {
          listsTrack.querySelector(`[data-list-id="${list.id}"] .list-title-input`)?.focus();
        } else if (action === 'sort-due' || action === 'sort-alpha') {
          const mine = state.cards.filter((c) => c.containerId === list.id);
          mine.sort((a, b) =>
            action === 'sort-due'
              ? (a.dueDate || '9999').localeCompare(b.dueDate || '9999')
              : a.title.localeCompare(b.title)
          );
          const updates = mine.map((c, idx) => {
            c.position = (idx + 1) * 1000;
            return sb.from('cards').update({ position: c.position }).eq('id', c.id);
          });
          renderAll();
          dbRun(Promise.all(updates).then((arr) => arr.find((r) => r.error) || { error: null }));
        } else if (action === 'clear-completed') {
          const ids = state.cards.filter((c) => c.containerId === list.id && c.completed).map((c) => c.id);
          state.cards = state.cards.filter((c) => !(c.containerId === list.id && c.completed));
          renderAll();
          if (ids.length) dbRun(sb.from('cards').delete().in('id', ids));
        } else if (action === 'delete') {
          board.lists = board.lists.filter((l) => l.id !== list.id);
          state.cards = state.cards.filter((c) => c.containerId !== list.id);
          renderAll();
          dbRun(sb.from('lists').delete().eq('id', list.id));
          showToast(`Deleted list "${list.title}"`);
        }
      });
    });

    // Planner Navigation
    document.getElementById('planner-prev-week').addEventListener('click', () => {
      plannerWeekOffset -= 1;
      renderPlanner();
    });
    document.getElementById('planner-today').addEventListener('click', () => {
      plannerWeekOffset = 0;
      renderPlanner();
    });
    document.getElementById('planner-next-week').addEventListener('click', () => {
      plannerWeekOffset += 1;
      renderPlanner();
    });

    // Bottom Floating Dock
    document.querySelectorAll('.dock-btn[data-dock]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.dock;
        if (mode === 'switcher') {
          openBoardSwitcher();
          return;
        }
        if (mode === 'inbox') state.inboxCollapsed = false;
        state.activeView = mode;
        renderAll();
      });
    });

    // Rich Card Detail Modal Events
    document.getElementById('close-detail-modal').addEventListener('click', closeCardDetailModal);
    document.getElementById('card-detail-modal').addEventListener('click', (e) => {
      if (e.target.id === 'card-detail-modal') closeCardDetailModal();
    });

    document.getElementById('detail-complete-toggle').addEventListener('click', () => {
      if (activeCardId) toggleCardComplete(activeCardId);
    });

    document.getElementById('detail-card-title').addEventListener('change', (e) => {
      const card = state.cards.find((c) => c.id === activeCardId);
      const val = e.target.value.trim();
      if (card && val) {
        card.title = val;
        syncCardFields(card, { title: val });
      }
    });

    document.getElementById('detail-due-input').addEventListener('change', (e) => {
      const card = state.cards.find((c) => c.id === activeCardId);
      if (card) {
        card.dueDate = e.target.value;
        syncCardFields(card, { due_date: card.dueDate || null });
      }
    });

    document.getElementById('detail-clear-due').addEventListener('click', () => {
      const card = state.cards.find((c) => c.id === activeCardId);
      if (card) {
        card.dueDate = '';
        syncCardFields(card, { due_date: null });
      }
    });

    document.getElementById('detail-desc-input').addEventListener('input', (e) => {
      const card = state.cards.find((c) => c.id === activeCardId);
      if (!card) return;
      card.description = e.target.value;
      clearTimeout(descDebounceTimer);
      descDebounceTimer = setTimeout(() => {
        syncCardFields(card, { description: card.description });
      }, 350);
    });

    document.getElementById('toggle-desc-preview').addEventListener('click', (e) => {
      const textarea = document.getElementById('detail-desc-input');
      const preview = document.getElementById('detail-desc-preview');
      const showingPreview = !preview.classList.contains('hidden');
      preview.classList.toggle('hidden', showingPreview);
      textarea.classList.toggle('hidden', !showingPreview);
      e.target.textContent = showingPreview ? 'Preview' : 'Edit';
    });

    document.getElementById('detail-remove-cover-btn').addEventListener('click', () => {
      const card = state.cards.find((c) => c.id === activeCardId);
      if (card) {
        card.cover = '';
        syncCardFields(card, { cover: '' });
      }
    });

    const chkInput = document.getElementById('new-checklist-item-input');
    const addChkItem = () => {
      const card = state.cards.find((c) => c.id === activeCardId);
      const text = chkInput.value.trim();
      if (!card || !text) return;
      card.checklist.push({ id: S.uid(), text, done: false });
      chkInput.value = '';
      syncCardFields(card, { checklist: card.checklist });
    };
    document.getElementById('add-checklist-item-btn').addEventListener('click', addChkItem);
    chkInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addChkItem();
      }
    });

    const commentInput = document.getElementById('new-comment-input');
    const saveComment = () => {
      const card = state.cards.find((c) => c.id === activeCardId);
      const text = commentInput.value.trim();
      if (!card || !text) return;
      card.activity = card.activity || [];
      card.activity.unshift({ id: S.uid(), text, time: Date.now(), isComment: true });
      commentInput.value = '';
      syncCardFields(card, { activity: card.activity });
    };
    document.getElementById('save-comment-btn').addEventListener('click', saveComment);
    commentInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveComment();
      }
    });

    document.getElementById('sidebar-labels-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      togglePopover('labels-picker-popover');
    });

    document.getElementById('create-custom-label-btn').addEventListener('click', () => {
      const name = document.getElementById('custom-label-name').value.trim();
      if (!name) return;
      const newLbl = { id: S.uid(), name, color: selectedCustomLabelColor };
      state.labels.push(newLbl);
      const card = state.cards.find((c) => c.id === activeCardId);
      if (card) card.labels.push(newLbl.id);
      document.getElementById('custom-label-name').value = '';
      renderAll();
      dbRun(
        sb
          .from('labels')
          .insert({ id: newLbl.id, user_id: currentUser.id, name: newLbl.name, color: newLbl.color })
          .then((res) => {
            if (res.error) return res;
            if (card) return sb.from('cards').update({ labels: card.labels }).eq('id', card.id);
            return res;
          })
      );
    });

    document.getElementById('sidebar-cover-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      togglePopover('cover-picker-popover');
    });

    document.getElementById('sidebar-move-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      togglePopover('move-card-popover');
    });

    document.getElementById('confirm-move-card-btn').addEventListener('click', () => {
      if (!activeCardId) return;
      const [bId, cId] = document.getElementById('move-dest-select').value.split('::');
      closeAllPopovers();
      moveCardToContainer(activeCardId, bId, cId);
      showToast('Card moved');
    });

    document.getElementById('sidebar-copy-btn').addEventListener('click', () => {
      const card = state.cards.find((c) => c.id === activeCardId);
      if (!card) return;
      const copy = structuredClone(card);
      copy.id = S.uid();
      copy.title = `${card.title} (Copy)`;
      copy.position = computePositionForDrop(card.containerId, null, null);
      copy.createdAt = Date.now();
      copy.activity = [{ id: S.uid(), text: 'Copied card', time: Date.now(), isComment: false }];
      state.cards.push(copy);
      renderAll();
      dbRun(sb.from('cards').insert(S.mapCardToDb(copy, currentUser.id)));
      showToast('Card copied');
    });

    document.getElementById('sidebar-delete-btn').addEventListener('click', () => {
      if (!activeCardId) return;
      const id = activeCardId;
      state.cards = state.cards.filter((c) => c.id !== id);
      closeCardDetailModal();
      renderAll();
      dbRun(sb.from('cards').delete().eq('id', id));
      showToast('Card deleted');
    });

    // Quick Create Modal
    document.querySelectorAll('[data-create-tab]').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => openQuickCreateModal(tabBtn.dataset.createTab));
    });

    document.querySelectorAll('#qc-board-bg-options .mini-bg-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        document.querySelectorAll('#qc-board-bg-options .mini-bg-pill').forEach((p) => p.classList.remove('active'));
        pill.classList.add('active');
        selectedNewBoardBg = pill.dataset.bg;
      });
    });

    document.getElementById('quick-create-card-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const title = document.getElementById('qc-card-title').value.trim();
      if (!title) return;
      const dest = document.getElementById('qc-card-dest').value;
      const due = document.getElementById('qc-card-due').value;
      createCard({ title, boardId: getActiveBoard().id, containerId: dest, dueDate: due });
      e.target.reset();
      document.getElementById('quick-create-modal').classList.add('hidden');
      showToast('Card created');
    });

    document.getElementById('quick-create-board-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const title = document.getElementById('qc-board-title').value.trim();
      if (!title) return;

      const boardId = S.uid();
      const defaultLists = [
        { id: S.uid(), boardId, title: 'Today', collapsed: false, position: 0 },
        { id: S.uid(), boardId, title: 'In Progress', collapsed: false, position: 1 },
        { id: S.uid(), boardId, title: 'Completed', collapsed: false, position: 2 },
      ];
      const newBoard = {
        id: boardId,
        title,
        background: selectedNewBoardBg,
        starred: false,
        position: state.boards.length,
        lists: defaultLists,
      };

      state.boards.push(newBoard);
      state.activeBoardId = boardId;
      state.activeView = 'board';
      e.target.reset();
      document.getElementById('quick-create-modal').classList.add('hidden');
      renderAll();

      dbRun(
        sb
          .from('boards')
          .insert({
            id: boardId,
            user_id: currentUser.id,
            title,
            background: selectedNewBoardBg,
            starred: false,
            position: newBoard.position,
          })
          .then((res) => {
            if (res.error) return res;
            return sb.from('lists').insert(
              defaultLists.map((l) => ({
                id: l.id,
                user_id: currentUser.id,
                board_id: boardId,
                title: l.title,
                collapsed: false,
                position: l.position,
              }))
            );
          })
      );
      showToast(`Created board "${title}"`);
    });

    // Switcher Modal
    document.getElementById('switcher-search-input').addEventListener('input', renderBoardSwitcherGrid);
    document.getElementById('switcher-new-board-btn').addEventListener('click', () => {
      document.getElementById('board-switcher-modal').classList.add('hidden');
      openQuickCreateModal('board');
    });

    // Share Modal
    document.getElementById('share-board-btn').addEventListener('click', () => {
      document.getElementById('share-modal').classList.remove('hidden');
    });
    document.getElementById('share-invite-btn').addEventListener('click', () => {
      const input = document.getElementById('share-invite-input');
      const val = input.value.trim();
      if (!val) return;
      const row = document.createElement('div');
      row.className = 'member-row';
      row.innerHTML = `<span class="avatar-badge sm">${val.slice(0, 2).toUpperCase()}</span><div><strong>${val.replace(
        /</g,
        '&lt;'
      )}</strong><small>Invited Member</small></div>`;
      document.getElementById('share-members-list').appendChild(row);
      input.value = '';
      showToast(`Invited ${val}`);
    });
    document.getElementById('copy-board-link-btn').addEventListener('click', () => {
      if (navigator.clipboard) navigator.clipboard.writeText(window.location.href).catch(() => {});
      showToast('Board link copied to clipboard');
    });

    // Reset Demo Data in Cloud
    document.getElementById('reset-demo-btn').addEventListener('click', async () => {
      if (!sb || !currentUser) return;
      document.getElementById('help-modal').classList.add('hidden');
      setSyncStatus('syncing', 'Resetting...');
      try {
        state = await S.resetDemoWorkspace(sb, currentUser.id);
        setSyncStatus('synced', 'Live Sync');
        renderAll();
        showToast('Cloud demo workspace restored');
      } catch (err) {
        setSyncStatus('offline', 'Sync error');
        showToast(`Reset failed: ${err.message}`);
      }
    });

    // Generic modal close
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.getElementById(btn.dataset.closeModal).classList.add('hidden');
      });
    });

    document.querySelectorAll('.modal-overlay').forEach((overlay) => {
      if (overlay.id === 'card-detail-modal') return;
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) overlay.classList.add('hidden');
      });
    });

    document.addEventListener('click', (e) => {
      if (!e.target.closest('.popover-panel') && !e.target.closest('.popover-anchor')) {
        closeAllPopovers();
      }
    });

    window.addEventListener('resize', () => {
      if (currentUser) renderAll();
    });

    // Keyboard Shortcuts
    document.addEventListener('keydown', (e) => {
      if (!currentUser) return;
      const tag = document.activeElement?.tagName;
      const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

      if (e.key === 'Escape') {
        closeAllPopovers();
        closeCardDetailModal();
        document.querySelectorAll('.modal-overlay').forEach((m) => m.classList.add('hidden'));
        if (isTyping) document.activeElement.blur();
        return;
      }

      if (isTyping || e.metaKey || e.ctrlKey || e.altKey) return;

      const key = e.key.toLowerCase();
      if (key === 'n' || key === 'c') {
        e.preventDefault();
        openQuickCreateModal('card');
      } else if (key === 'f') {
        e.preventDefault();
        globalSearchInput.focus();
      } else if (key === 'b') {
        e.preventDefault();
        openBoardSwitcher();
      }
    });
  }

  /* --------------------------------------------------------------------------
     PWA Service Worker Registration & Boot
     -------------------------------------------------------------------------- */

  function registerServiceWorker() {
    if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  initEvents();
  registerServiceWorker();
  initSupabaseAndAuth();
})();
