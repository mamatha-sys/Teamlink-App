import { useEffect, useState } from 'react';
import { matchPath, NavLink, useLocation } from 'react-router-dom';
import { t } from './lang/index.jsx';

const ICONS = {
  home: 'M4 11 12 4l8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z',
  people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M16 4.4a3.5 3.5 0 0 1 0 6.2M18 14.6c2.1.9 3.5 2.8 3.5 5.4',
  person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20.5c0-3.9 3.4-6.5 7.5-6.5s7.5 2.6 7.5 6.5',
  partner: 'M10 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20c0-3.6 3.1-6 7-6s7 2.4 7 6M19 7v6M16 10h6',
  case: 'M4 8h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1zM9 8V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3M3 13h18',
  building: 'M5 21V4a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v17M15 9h3a1 1 0 0 1 1 1v11M3 21h18M9 7h2M9 11h2M9 15h2',
  rupee: 'M7 4h10M7 8.5h10M7 4h3a4.5 4.5 0 0 1 0 9H7l7 7',
  phone: 'M6 3h3l2 5-2.5 1.5a11 11 0 0 0 6 6L16 13l5 2v3a3 3 0 0 1-3 3A15 15 0 0 1 3 6a3 3 0 0 1 3-3z',
  shield: 'M12 3l8 3v6c0 4.5-3.3 7.8-8 9-4.7-1.2-8-4.5-8-9V6zM12 8v5M12 16.5v.01',
  chat: 'M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-8l-5 4v-4H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM8 11h8',
  paper: 'M6 3h8l5 5v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM14 3v5h5M9 13h6M9 17h6',
  check: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8 12.5l2.7 2.7L16 9.5',
  more: 'M4 6h16M4 12h16M4 18h16',
  close: 'M6 6l12 12M18 6L6 18',
  down: 'M6 9l6 6 6-6',
};
const Icon = ({ name, className = '' }) => <svg className={`icon ${className}`} viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[name]} /></svg>;

// Splits the pages a person may open into the everyday ones and the rest. Nothing is left out.
function split(items, role) {
  const isMain = (m) => m.main === true || !!m.main?.includes(role);
  const main = items.filter(isMain);
  const rest = items.filter((m) => !isMain(m));
  return rest.length > 1 ? { main, rest } : { main: [...main, ...rest], rest: [] }; // one page needs no "More"
}

export function SideMenu({ items, role, close }) {
  const { pathname } = useLocation();
  const [chosen, setChosen] = useState(null); // null: open only when the page on screen is inside
  useEffect(() => setChosen(null), [pathname]);
  const { main, rest } = split(items, role);
  const open = chosen ?? rest.some((m) => matchPath({ path: m.to, end: !!m.end }, pathname));
  const link = (m, icon) => <NavLink key={m.to} to={m.to} end={m.end} onClick={close}>{icon && <Icon name={m.icon} />}{t(m.label)}</NavLink>;
  return (
    <nav aria-label={t('Menu')}>
      {main.map((m) => link(m, true))}
      {rest.length > 0 && <button className="more" aria-expanded={open} onClick={() => setChosen(!open)}><Icon name="more" />{t('More')}<Icon name="down" className="turn" /></button>}
      {open && <div className="more-list">{[...new Set(rest.map((m) => m.group))].map((group) => <div key={group ?? ''}>{group && <h2>{t(group)}</h2>}{rest.filter((m) => m.group === group).map((m) => link(m))}</div>)}</div>}
    </nav>
  );
}

// On a phone: the four main pages under the thumb, and the whole menu one tap away.
export function BottomBar({ items, role, open, setOpen }) {
  return (
    <nav className="bottom" aria-label={t('Main pages')}>
      {split(items, role).main.slice(0, 4).map((m) => <NavLink key={m.to} to={m.to} end={m.end} onClick={() => setOpen(false)}><Icon name={m.icon} />{t(m.label)}</NavLink>)}
      <button aria-expanded={open} onClick={() => setOpen(!open)}><Icon name={open ? 'close' : 'more'} />{t(open ? 'Close' : 'Menu')}</button>
    </nav>
  );
}
