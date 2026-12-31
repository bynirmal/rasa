// Rasa by Vivana — Shared Supabase Client & Realtime Data Helpers
(function () {
  const cfg = window.RASA_CONFIG;
  let client = null;

  function getClient() {
    if (client) return client;
    if (window.supabase && typeof window.supabase.createClient === 'function') {
      client = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_PUBLISHABLE_KEY, {
        realtime: { params: { eventsPerSecond: 10 } }
      });
    }
    return client;
  }

  function formatRelativeTime(isoString) {
    if (!isoString) return 'Just now';
    const diffMs = Date.now() - new Date(isoString).getTime();
    const mins = Math.max(0, Math.floor(diffMs / 60000));
    if (mins < 1) return 'Just now';
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    const days = Math.floor(hrs / 24);
    return `${days}d ago`;
  }

  function formatINR(amount) {
    return '₹' + Number(amount || 0).toLocaleString('en-IN');
  }

  function getFallbackImageForCategory(category) {
    if (category === 'Biryanis & Pulao') return 'images/image_2.png';
    if (category === 'Non-Veg / Grilled Chicken Starters' || category === 'Tandoori & Kebab Starters') return 'images/image_4.png';
    if (category === 'North Indian Curries' || category === 'Indian Breads & Rice' || category === 'Soups') return 'images/image_3.png';
    return 'images/image_1.png';
  }

  async function fetchMenuItems() {
    const sb = getClient();
    if (!sb) throw new Error('Supabase SDK not loaded');
    const { data, error } = await sb
      .from('menu_items')
      .select('*')
      .eq('available', true)
      .order('sort_order', { ascending: true });
    if (error) throw error;
    return (data || []).map((row) => ({
      id: row.id,
      name: row.name,
      category: row.category,
      desc: row.description,
      price: row.price,
      veg: row.is_veg,
      popular: row.is_popular,
      image: row.image_url,
      fallbackImage: getFallbackImageForCategory(row.category)
    }));
  }

  async function fetchTables() {
    const sb = getClient();
    if (!sb) throw new Error('Supabase SDK not loaded');
    const { data, error } = await sb
      .from('restaurant_tables')
      .select('*')
      .order('table_number', { ascending: true });
    if (error) throw error;
    return data || [];
  }

  async function fetchOpenOrdersForTable(tableNumber) {
    const sb = getClient();
    if (!sb) throw new Error('Supabase SDK not loaded');
    const { data, error } = await sb
      .from('orders')
      .select('*')
      .eq('table_number', Number(tableNumber))
      .eq('is_closed', false)
      .order('created_at', { ascending: false });
    if (error) throw error;
    return data || [];
  }

  async function closeTableOrders(tableNumber) {
    if (sessionStorage.getItem('rasa_owner_auth') !== 'true') {
      throw new Error('Only the owner can close a table.');
    }
    const sb = getClient();
    if (!sb) return null;
    const { error } = await sb
      .from('orders')
      .update({ status: 'Served', is_closed: true })
      .eq('table_number', Number(tableNumber))
      .eq('is_closed', false);
    if (error) throw error;
    return true;
  }

  async function setTableStatus(tableNumber, status) {
    const sb = getClient();
    if (!sb) return null;
    // Only the owner may mark a table Empty/Free (close it)
    if (status === 'Free' && sessionStorage.getItem('rasa_owner_auth') !== 'true') {
      throw new Error('Only the owner can close or free a table.');
    }
    const { data, error } = await sb
      .from('restaurant_tables')
      .update({ status })
      .eq('table_number', Number(tableNumber))
      .select()
      .single();
    if (error) throw error;

    // When owner marks a table Empty, close its open orders so the next guest starts fresh
    if (status === 'Free') {
      try {
        await closeTableOrders(tableNumber);
      } catch (_) {}
    }
    return data;
  }

  async function fetchOrders() {
    const sb = getClient();
    if (!sb) throw new Error('Supabase SDK not loaded');
    const { data, error } = await sb
      .from('orders')
      .select('*')
      .order('created_at', { ascending: false });
    if (error) throw error;
    return data || [];
  }

  async function createOrder(payload) {
    const orderCode = 'ORD-' + String(Math.floor(200 + Math.random() * 799)) + String(Date.now()).slice(-2);
    const record = {
      order_code: orderCode,
      table_number: Number(payload.tableNumber),
      items: payload.items,
      note: payload.note || 'Standard spice level',
      payment_mode: payload.paymentMode || 'Collect by Waiter',
      subtotal: Math.round(payload.subtotal),
      gst: Math.round(payload.gst),
      total_amount: Math.round(payload.totalAmount),
      status: 'Preparing'
    };

    // Always sync to localStorage for instant cross-tab visibility
    try {
      const existing = JSON.parse(localStorage.getItem('rasa_live_orders') || '[]');
      existing.unshift({ ...record, created_at: new Date().toISOString() });
      localStorage.setItem('rasa_live_orders', JSON.stringify(existing.slice(0, 50)));
    } catch (_) {}

    const sb = getClient();
    if (!sb) return record;

    const { data, error } = await sb.from('orders').insert(record).select().single();
    if (error) throw error;

    // Mark table occupied in Supabase
    try {
      await setTableStatus(payload.tableNumber, 'Occupied');
    } catch (_) {}

    return data;
  }

  async function updateOrderStatus(orderIdOrCode, nextStatus, tableNumber) {
    const sb = getClient();
    if (!sb) return null;

    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(orderIdOrCode));
    const query = sb.from('orders').update({ status: nextStatus });
    const { data, error } = await (isUuid ? query.eq('id', orderIdOrCode) : query.eq('order_code', orderIdOrCode)).select().single();
    if (error) throw error;

    // Keep table occupied until owner explicitly marks it Empty/closes it
    if (tableNumber && nextStatus !== 'Served') {
      try {
        await setTableStatus(tableNumber, 'Occupied');
      } catch (_) {}
    }

    return data;
  }

  async function fetchReservations() {
    const sb = getClient();
    if (!sb) throw new Error('Supabase SDK not loaded');
    const { data, error } = await sb
      .from('reservations')
      .select('*')
      .order('created_at', { ascending: false });
    if (error) throw error;
    return data || [];
  }

  async function createReservation(payload) {
    const resCode = 'RES-' + String(Math.floor(300 + Math.random() * 699)) + String(Date.now()).slice(-1);
    const record = {
      res_code: resCode,
      guest_name: payload.guestName,
      phone: payload.phone,
      party_size: payload.partySize,
      time_slot: payload.timeSlot,
      seating: payload.seating || 'Private Family Lounge',
      occasion: payload.occasion || 'Family Dining',
      status: 'Confirmed'
    };

    try {
      const existing = JSON.parse(localStorage.getItem('rasa_reservations') || '[]');
      existing.unshift({ ...record, created_at: new Date().toISOString() });
      localStorage.setItem('rasa_reservations', JSON.stringify(existing.slice(0, 50)));
    } catch (_) {}

    const sb = getClient();
    if (!sb) return record;
    const { data, error } = await sb.from('reservations').insert(record).select().single();
    if (error) throw error;
    return data;
  }

  async function updateReservationStatus(resIdOrCode, nextStatus) {
    const sb = getClient();
    if (!sb) return null;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(resIdOrCode));
    const query = sb.from('reservations').update({ status: nextStatus });
    const { data, error } = await (isUuid ? query.eq('id', resIdOrCode) : query.eq('res_code', resIdOrCode)).select().single();
    if (error) throw error;
    return data;
  }

  async function logQrScan(tableNumber, source = 'qr') {
    const t = Number(tableNumber);
    if (!t || t < 1 || t > cfg.TOTAL_TABLES) return null;

    // Short 10s debounce per table in the same tab to prevent accidental duplicate inserts
    try {
      const key = `rasa_last_scan_t${t}`;
      const last = Number(sessionStorage.getItem(key) || '0');
      if (Date.now() - last < 10000) return null;
      sessionStorage.setItem(key, String(Date.now()));
    } catch (_) {}

    const ua = (navigator.userAgent || '').slice(0, 120);
    const record = {
      table_number: t,
      source,
      user_agent: ua
    };

    try {
      const existing = JSON.parse(localStorage.getItem('rasa_qr_scans') || '[]');
      existing.unshift({ ...record, scanned_at: new Date().toISOString() });
      localStorage.setItem('rasa_qr_scans', JSON.stringify(existing.slice(0, 30)));
    } catch (_) {}

    const sb = getClient();
    if (!sb) return record;
    const { data, error } = await sb.from('qr_scans').insert(record).select().single();
    if (error) {
      console.warn('QR scan log error:', error.message);
      return null;
    }
    return data;
  }

  async function fetchQrScans(limit = 20) {
    const sb = getClient();
    if (!sb) throw new Error('Supabase SDK not loaded');
    const { data, error } = await sb
      .from('qr_scans')
      .select('*')
      .order('scanned_at', { ascending: false })
      .limit(limit);
    if (error) throw error;
    return data || [];
  }

  function subscribeRealtime(handlers) {
    const sb = getClient();
    if (!sb) return null;
    const channel = sb
      .channel('rasa-live-channel')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, (payload) => {
        if (handlers.onOrders) handlers.onOrders(payload);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'reservations' }, (payload) => {
        if (handlers.onReservations) handlers.onReservations(payload);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'restaurant_tables' }, (payload) => {
        if (handlers.onTables) handlers.onTables(payload);
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'qr_scans' }, (payload) => {
        if (handlers.onQrScans) handlers.onQrScans(payload);
      })
      .subscribe((status) => {
        if (handlers.onStatus) handlers.onStatus(status);
      });
    return channel;
  }

  window.RasaDB = {
    getClient,
    formatRelativeTime,
    formatINR,
    getFallbackImageForCategory,
    fetchMenuItems,
    fetchTables,
    setTableStatus,
    fetchOrders,
    fetchOpenOrdersForTable,
    closeTableOrders,
    createOrder,
    updateOrderStatus,
    fetchReservations,
    createReservation,
    updateReservationStatus,
    logQrScan,
    fetchQrScans,
    subscribeRealtime
  };
})();
