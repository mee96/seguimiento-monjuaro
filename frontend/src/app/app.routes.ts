import { requireNotReady, requireReady } from './core/auth/auth.guards';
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
  {
    path: 'sincronizacion/conflictos',
    title: 'Elegir versión',
    canActivate: [requireReady],
    loadComponent: () => import('./features/conflicts/conflicts').then((m) => m.Conflicts),
  },
  {
    path: 'registrar/medidas',
    title: 'Medidas',
    canActivate: [requireReady],
    canDeactivate: [(form: { canLeave: () => boolean | Promise<boolean> }) => form.canLeave()],
    loadComponent: () => import('./features/body/measurement-form').then((m) => m.MeasurementForm),
  },
  {
    path: 'registrar/peso',
    title: 'Peso',
    canActivate: [requireReady],
    canDeactivate: [(form: { canLeave: () => boolean | Promise<boolean> }) => form.canLeave()],
    loadComponent: () => import('./features/body/weigh-in').then((m) => m.WeighIn),
  },
  {
    path: 'tratamiento/fechas',
    title: 'Fechas previstas',
    canActivate: [requireReady],
    canDeactivate: [(form: { canLeave: () => boolean | Promise<boolean> }) => form.canLeave()],
    loadComponent: () =>
      import('./features/treatment/treatment-editor').then((m) => m.TreatmentEditor),
  },
  {
    path: 'tratamiento/pauta',
    title: 'Pauta',
    canActivate: [requireReady],
    canDeactivate: [(form: { canLeave: () => boolean | Promise<boolean> }) => form.canLeave()],
    loadComponent: () =>
      import('./features/treatment/treatment-editor').then((m) => m.TreatmentEditor),
  },
  {
    path: 'registrar/inyeccion',
    title: 'Inyección',
    canActivate: [requireReady],
    canDeactivate: [(form: { canLeave: () => boolean | Promise<boolean> }) => form.canLeave()],
    loadComponent: () =>
      import('./features/treatment/treatment-editor').then((m) => m.TreatmentEditor),
  },
  ...destinations.map(({ path, title }) => ({
    path,
    title,
    canDeactivate:
      path === 'diario' ? [(page: { canLeave(): Promise<boolean> }) => page.canLeave()] : [],
    canActivate: [requireReady],
    loadComponent: () => {
      switch (path) {
        case '':
          return import('./features/home/home').then((m) => m.Home);
        case 'diario':
          return import('./features/diary/diary-page').then((m) => m.DiaryPage);
        case 'registrar':
          return import('./features/treatment/register').then((m) => m.Register);
        case 'tratamiento':
          return import('./features/treatment/treatment-page').then((m) => m.TreatmentPage);
        default:
          return import('./features/body/body-page').then((m) => m.BodyPage);
      }
    },
  })),
  {
    path: 'acceso',
    title: 'Acceso',
    loadComponent: () => import('./features/sign-in/sign-in').then((m) => m.SignIn),
  },
  {
    path: 'registro',
    title: 'Crear cuenta',
    canActivate: [requireNotReady],
    loadComponent: () => import('./features/sign-in/register').then((m) => m.RegisterAccount),
  },
  {
    path: 'privacidad',
    title: 'Privacidad',
    loadComponent: () => import('./features/privacy').then((m) => m.Privacy),
  },
  {
    path: 'cuenta',
    title: 'Tu cuenta',
    canActivate: [requireReady],
    loadComponent: () => import('./features/account').then((m) => m.Account),
  },
  {
    path: 'estilos',
    title: 'Estilos',
    loadComponent: () => import('./features/styles/styles').then((m) => m.Styles),
  },
  { path: '**', redirectTo: '' },
];
