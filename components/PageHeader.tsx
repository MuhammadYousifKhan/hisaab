// The top of every page: where you are, what the page is called, one line about it, and its main actions.
import Link from 'next/link';
import type { ReactNode } from 'react';
import Icon, { type IconName } from './shell/Icon';

export default function PageHeader({ title, description, back, actions, icon, children }: {
  title: ReactNode; description?: ReactNode; back?: { href: string; label: string }; actions?: ReactNode; icon?: IconName; children?: ReactNode;
}) {
  return (
    <header className="page-head">
      <div className="page-title">
        {back && <p className="crumbs"><Link href={back.href}>{back.label}</Link><span aria-hidden="true">/</span></p>}
        <div className="page-name">
          {icon && <span className="page-icon"><Icon name={icon} size={22} /></span>}
          <h1>{title}</h1>
        </div>
        {description && <p className="page-desc">{description}</p>}
        {children}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}
