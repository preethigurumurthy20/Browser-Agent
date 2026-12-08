const $ = id => document.getElementById(id);
const show = n => [1, 2, 3, 4, 5].forEach(i => ($('s' + i).hidden = i !== n));
const TRAINS = [
  { no: 'T1001', name: 'Sample Mail', dur: '7h 10m', fare: 780, seats: 42 },
  { no: 'T1002', name: 'Sample Express', dur: '5h 45m', fare: 910, seats: 18 },
  { no: 'T1003', name: 'Sample Superfast', dur: '4h 55m', fare: 990, seats: 1 }
];
let chosen;
$('search').onclick = () => {
  if (!['from', 'to', 'date', 'count', 'class'].every(i => $(i).value)) return alert('Fill all fields');
  $('results').replaceChildren(...TRAINS.map(t => {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${t.no} ${t.name}</td><td>${t.dur}</td><td>${$('class').value}</td><td>₹${t.fare}</td><td>${t.seats} seats</td><td><button>Select</button></td>`;
    tr.querySelector('button').onclick = () => {
      chosen = t;
      $('rows').innerHTML = Array.from({ length: +$('count').value }, (_, i) =>
        `<fieldset><legend>Traveller ${i + 1}</legend><label>Passenger name <input name="pname"></label><label>Age <input name="age" type="number"></label><label>Gender <select name="gender"><option value="">Choose</option><option>Female</option><option>Male</option><option>Other</option></select></label></fieldset>`).join('');
      show(3);
    };
    return tr;
  }));
  show(2);
};
$('review').onclick = () => {
  if ([...document.querySelectorAll('#rows input,#rows select')].some(e => !e.value)) return alert('Fill all details');
  $('summary').textContent = `${chosen.no} ${chosen.name}, ${$('from').value} to ${$('to').value} on ${$('date').value}, ${$('class').value}. Total ₹${chosen.fare * +$('count').value}`;
  show(4);
};
$('confirm').onclick = () => { $('ticket').textContent = `PNR: TEST-${Date.now().toString().slice(-6)} (simulated)`; show(5); };
