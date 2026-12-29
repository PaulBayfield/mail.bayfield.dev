// The icons Mail needs besides the shared ones: Lucide paths, drawn with the shared Icon.

import { Icon, type IconProps } from "@paulbayfield/ui";

export const Inbox = ({ size }: IconProps) => (
  <Icon size={size}>
    <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
    <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
  </Icon>
);
export const Reply = ({ size }: IconProps) => (
  <Icon size={size}>
    <polyline points="9 17 4 12 9 7" />
    <path d="M20 18v-2a4 4 0 0 0-4-4H4" />
  </Icon>
);
export const ReplyAll = ({ size }: IconProps) => (
  <Icon size={size}>
    <polyline points="7 17 2 12 7 7" />
    <polyline points="12 17 7 12 12 7" />
    <path d="M22 18v-2a4 4 0 0 0-4-4H7" />
  </Icon>
);
export const Forward = ({ size }: IconProps) => (
  <Icon size={size}>
    <polyline points="15 17 20 12 15 7" />
    <path d="M4 18v-2a4 4 0 0 1 4-4h12" />
  </Icon>
);
export const MailOpen = ({ size }: IconProps) => (
  <Icon size={size}>
    <path d="M21.2 8.4c.5.38.8.97.8 1.6v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V10a2 2 0 0 1 .8-1.6l8-6a2 2 0 0 1 2.4 0l8 6Z" />
    <path d="m22 10-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 10" />
  </Icon>
);
export const FolderInput = ({ size }: IconProps) => (
  <Icon size={size}>
    <path d="M2 9V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-1" />
    <path d="M2 13h10" />
    <path d="m9 16 3-3-3-3" />
  </Icon>
);
export const Bold = ({ size }: IconProps) => (
  <Icon size={size}>
    <path d="M6 12h9a4 4 0 0 1 0 8H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h7a4 4 0 0 1 0 8" />
  </Icon>
);
export const Italic = ({ size }: IconProps) => (
  <Icon size={size}>
    <path d="M19 4h-9M14 20H5M15 4 9 20" />
  </Icon>
);
export const Underline = ({ size }: IconProps) => (
  <Icon size={size}>
    <path d="M6 4v6a6 6 0 0 0 12 0V4M4 20h16" />
  </Icon>
);
