const $ = id => document.getElementById(id);
const CATALOG = [
  { id: 'P1', cat: 'laptop', name: 'LiteBook 14', specs: '8 GB RAM, 512 GB SSD, 1.3 kg', price: 46500, rating: 4.3 },
  { id: 'P2', cat: 'laptop', name: 'ProBook 15', specs: '16 GB RAM, 512 GB SSD, 1.6 kg', price: 54900, rating: 4.7 },
  { id: 'P3', cat: 'laptop', name: 'UltraBook X', specs: '16 GB RAM, 1 TB SSD, 1.1 kg', price: 72000, rating: 4.8 },
  { id: 'P4', cat: 'headphones', name: 'StudioWave ANC', specs: '35h battery, Bluetooth 5.3, USB-C', price: 4200, rating: 4.6 },
  { id: 'P5', cat: 'headphones', name: 'CityBuds Lite', specs: '20h battery, Bluetooth 5.2, USB-C', price: 1990, rating: 4.1 }
];

const cart = [];

function renderCart() {
  $('cartSection').hidden = cart.length === 0;
  $('cartItems').replaceChildren(...cart.map(item => {
    const li = document.createElement('li');
    li.textContent = `${item.name} (${item.specs}) — ₹${item.price}`;
    return li;
  }));
  const total = cart.reduce((s, i) => s + i.price, 0);
  $('cartTotal').textContent = `Cart total: ₹${total}`;
}

$('shopForm').onsubmit = e => {
  e.preventDefault();
  const q = $('shopQuery').value.trim().toLowerCase();
  const matches = CATALOG.filter(p => !q || p.cat.includes(q) || p.name.toLowerCase().includes(q) || p.specs.toLowerCase().includes(q));
  $('shopResults').replaceChildren(...matches.map(p => {
    const card = document.createElement('article');
    card.className = 'card';
    card.innerHTML = `<div><strong>${p.name}</strong><div class="specs">${p.specs} · Rating ${p.rating}</div><div>₹${p.price}</div></div><button type="button">Add to cart</button>`;
    card.querySelector('button').onclick = () => {
      cart.push(p);
      renderCart();
    };
    return card;
  }));
  $('shopResultsSection').hidden = false;
  $('orderSection').hidden = true;
};

$('placeOrder').onclick = () => {
  if (!cart.length) return;
  $('orderConfirm').textContent = `Order confirmed: SHOP-${Date.now().toString().slice(-6)} (simulated)`;
  $('orderSection').hidden = false;
  $('cartSection').hidden = true;
};
