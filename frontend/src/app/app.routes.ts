import { requireReady } from './core/auth/auth.guards';
import { Routes } from '@angular/router';
import type { IconName } from './shared/icon';

export const destinations = [
  { path: '', title: 'Inicio', icon: 'home' },
  { path: 'diario', title: 'Diario', icon: 'book' },
  { path: 'registrar', title: 'Registrar', icon: 'plus' },
  { path: 'cuerpo', title: 'Cuerpo', icon: 'body' },
  { path: 'tratamiento', title: 'Tratamiento', icon: 'syringe' },
] satisfies { path: string; title: string; icon: IconName }[];

export const routes: Routes = [
  ...destinations.map(({ path, title }) => ({
    path,
    title,
    canActivate: [requireReady],
    loadComponent: () =>
      path === ''
        ? import('./features/home').then((m) => m.Home)
        : path === 'diario'
          ? import('./features/diary/diary-page').then((m) => m.DiaryPage)
          : import('./features/placeholder').then((m) => m.Placeholder),
  })),
  {
    path: 'acceso',
    title: 'Acceso',
    loadComponent: () => import('./features/sign-in/sign-in').then((m) => m.SignIn),
  },
  {
    path: 'estilos',
    title: 'Estilos',
    loadComponent: () => import('./features/styles/styles').then((m) => m.Styles),
  },
  { path: '**', redirectTo: '' },
];
