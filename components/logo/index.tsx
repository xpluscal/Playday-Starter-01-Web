import type { SVGProps } from 'react';

export interface LogoProps extends SVGProps<SVGSVGElement> {
  size?: string;
  variant?: 'full' | 'mark';
  color?: 'mono' | 'gradient';
}

export { default as MobiusLogo } from './mobius-logo';
