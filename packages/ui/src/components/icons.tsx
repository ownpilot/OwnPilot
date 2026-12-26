// Re-export icons from lucide-react (103 matching names)
export {
  Activity,
  AlertCircle,
  AlignLeft,
  ArrowLeft,
  AlertTriangle,
  Archive,
  Ban,
  BarChart,
  BookOpen,
  Bookmark,
  Bot,
  Brain,
  Building,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Circle,
  Clock,
  Code,
  Component,
  Container,
  Copy,
  Cpu,
  Database,
  DollarSign,
  Download,
  FileCode,
  Edit,
  Edit2,
  Edit3,
  ExternalLink,
  GripVertical,
  Eye,
  EyeOff,
  File,
  FileText,
  Filter,
  FlaskConical,
  Focus,
  Folder,
  FolderOpen,
  Gauge,
  GitBranch,
  Globe,
  HardDrive,
  Hash,
  Heart,
  History,
  Home,
  Image,
  Inbox,
  Info,
  Key,
  Layers,
  Layout,
  LayoutDashboard,
  LayoutTemplate,
  Lightbulb,
  Link,
  ListChecks,
  LayoutGrid,
  Rows3,
  Lock,
  LogOut,
  Mail,
  MapPin,
  Menu,
  MessageSquare,
  Mic,
  Minus,
  Monitor,
  MonitorCheck,
  Moon,
  PanelRight,
  Paperclip,
  Palette,
  Pause,
  Phone,
  Pin,
  Play,
  Plus,
  Power,
  Puzzle,
  Receipt,
  RefreshCw,
  Repeat,
  RotateCcw,
  Save,
  Search,
  Send,
  Server,
  Settings,
  Settings2,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Shuffle,
  Sparkles,
  Square,
  Star,
  StopCircle,
  Sun,
  Table,
  Target,
  Terminal,
  Trash,
  Trash2,
  Type,
  TrendingUp,
  Unlink,
  Unlock,
  Upload,
  User,
  UserCircle,
  Users,
  Volume2,
  Wrench,
  X,
  XCircle,
  Zap,
  Maximize2,
  Minimize2,
  StickyNote,
  Bell,
  GitMerge,
  Columns,
  Clipboard,
  PinOff,
  Code2,
  PenTool,
  FormInput,
  BarChart3,
  SkipForward,
  Wifi,
} from 'lucide-react';

// Custom icons not available in lucide-react
import type { SVGProps } from 'react';
import { createLucideIcon } from 'lucide-react';
type IconProps = SVGProps<SVGSVGElement>;

// Brand glyphs retained from Lucide 0.577.0, licensed ISC.
// Copyright (c) Lucide Contributors. Permission to use, copy, modify, and/or
// distribute this software for any purpose with or without fee is hereby
// granted, provided that the above copyright notice and this permission notice
// appear in all copies. THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS
// ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES
// OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
// ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
// WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION
// OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN
// CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
export const Github = createLucideIcon('Github', [
  [
    'path',
    {
      d: 'M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4',
      key: 'tonef',
    },
  ],
  ['path', { d: 'M9 18c-4.51 2-5-2-7-2', key: '9comsn' }],
]);
export const Twitter = createLucideIcon('Twitter', [
  [
    'path',
    {
      d: 'M22 4s-.7 2.1-2 3.4c1.6 10-9.4 17.3-18 11.6 2.2.1 4.4-.6 6-2C3 15.5.5 9.6 3 5c2.2 2.6 5.6 4.1 9 4-.9-4.2 4-6.6 7-3.8 1.1 0 3-1.2 3-1.2z',
      key: 'pff0z6',
    },
  ],
]);

export function Telegram(props: IconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M21.2 4.4 2.4 10.8c-.6.2-.6 1.1 0 1.3l4.6 1.7 1.8 5.6c.1.4.6.6.9.3l2.6-2.1 4.5 3.3c.4.3 1 .1 1.1-.4L21.8 5.3c.2-.6-.3-1.1-.6-.9Z" />
      <path d="m8.8 13.8 7.5-5.8" />
    </svg>
  );
}

export function WhatsApp(props: IconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M3 21l1.65-3.8a9 9 0 1 1 3.4 2.9L3 21" />
      <path d="M9 10a.5.5 0 0 0 1 0V9a.5.5 0 0 0-1 0v1a5 5 0 0 0 5 5h1a.5.5 0 0 0 0-1h-1a.5.5 0 0 0 0 1" />
    </svg>
  );
}

// Note: Info and Heart are re-exported from lucide-react above.
