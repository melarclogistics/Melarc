import {
  Archive,
  MapPinned,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Bike,
  Binoculars,
  Boxes,
  Building2,
  Calendar,
  Camera,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronsLeft,
  ChevronsRight,
  CircleAlert,
  CircleCheck,
  ClipboardList,
  ClipboardPlus,
  Ellipsis,
  Eye,
  EyeOff,
  Flag,
  Funnel,
  Gavel,
  Handshake,
  Image,
  ImageOff,
  Images,
  Info,
  LaptopMinimalCheck,
  ListChecks,
  LogOut,
  Lock,
  LockOpen,
  Menu,
  MessageSquareText,
  Monitor,
  MonitorSmartphone,
  Moon,
  Motorbike,
  Package,
  PhoneCall,
  PackagePlus,
  Plus,
  ReceiptText,
  RotateCcw,
  RotateCw,
  Route,
  Scale,
  Search,
  Store,
  Sun,
  TriangleAlert,
  User,
  UserPlus,
  Users,
  Wallet,
  Warehouse,
  WifiOff,
  X,
  ZoomIn,
  ZoomOut,
  type LucideIcon,
} from 'lucide-react';

/**
 * The one family of icons of the Ops Portal (DESIGN_SYSTEM section 24): **Lucide**, chosen by the Product Owner on 25 October 2026
 * (https://github.com/lucide-icons/lucide, ISC licence, `lucide-react`, self-hosted in the bundle and never loaded from a CDN).
 *
 * **This is the only file that imports `lucide-react`** (`test/icon-registry.test.ts` fails on any other, and ESLint refuses it), so the
 * rest of the application names an icon by what it means, never by the library's name for its picture, and a change of family or of a
 * picture is one line here. An icon is added to this list when a screen needs it, with the meaning it stands for: there is no catalogue
 * of icons nobody uses, and the build ships only the ones named here.
 *
 * Names are by meaning. The same meaning has the same picture everywhere: `warning` is the one picture for a thing that went wrong
 * (alerts, field errors), `success` for a thing that worked.
 */
export const ICONS = {
  // Status: they supplement the words, never replace them (DESIGN_SYSTEM section 24).
  warning: CircleAlert,
  success: CircleCheck,
  info: Info,
  filter: Funnel,

  // Navigation and the shell.
  'my-work': ListChecks,
  'pickup-requests': Package,
  'book-pickup': PackagePlus,
  'exception-approvals': Gavel,
  manifests: ClipboardList,
  'build-manifest': ClipboardPlus,
  // The work of the door and the failure (S1.30): a pickup that failed, a handshake that needs the office, a count that fell short and a count a vendor disputes.
  'failed-pickups': TriangleAlert,
  handshakes: Handshake,
  'short-counts': Scale,
  'collection-disputes': Flag,
  // Receiving at a hub (S1.35): the awaiting-receive queue's entry.
  receiving: Warehouse,
  // The parcels being searched for (S1.35c, D-D4): the list's entry.
  'missing-parcels': Binoculars,
  // The orders a hub makes for a vendor (S1.40): a slip with its lines, in a family of its own (the manifests' picture is a clipboard).
  orders: ReceiptText,
  'payer-corrections': Wallet,
  // The changes of address of confirmed orders (S1.39g): where an order is sent now.
  'address-changes': MapPinned,
  'closed-vendors': Archive,
  // The calls to recipients before dispatch (SLICE-002, E2): the queue's entry.
  'recipient-confirmation': PhoneCall,
  // Planning the day's deliveries (SLICE-002, E3): the parcels that are ready to be put on a run, and the runs of the day.
  'ready-pool': Boxes,
  'delivery-runs': Route,
  messages: MessageSquareText,
  staff: Users,
  'add-staff': UserPlus,
  sessions: MonitorSmartphone,
  'trusted-browsers': LaptopMinimalCheck,
  vendors: Store,
  // A business being added as a vendor (SLICE-008, the New menu's *New vendor*): the store of the sidebar is the vendors' place; a building says the business that is being added.
  'add-vendor': Building2,
  riders: Bike,
  // A rider being added (SLICE-009, the New menu's *New rider*): the bicycle of the sidebar is the roster's place; a motorbike says the rider who is being added.
  'add-rider': Motorbike,
  account: User,
  menu: Menu,
  close: X,
  'collapse-menu': ChevronsLeft,
  'expand-menu': ChevronsRight,
  'sign-out': LogOut,
  search: Search,
  plus: Plus,
  // The chevron of a button that opens a menu below it (the hub switcher's): a single chevron down, named for what it says (task R5.2, M16).
  'opens-menu': ChevronDown,
  'theme-light': Sun,
  'theme-dark': Moon,
  'theme-system': Monitor,

  // Controls.
  'show-password': Eye,
  'hide-password': EyeOff,
  'sort-ascending': ArrowUp,
  'sort-descending': ArrowDown,
  'sort-none': ArrowUpDown,
  'move-up': ChevronUp,
  'move-down': ChevronDown,
  previous: ChevronLeft,
  next: ChevronRight,
  calendar: Calendar,
  // The receiver's lock of an intake, held or free (S1.35).
  lock: Lock,
  'lock-open': LockOpen,
  // The kit (redesign step R5): the overflow menu of a record's acts. (The "+" of adding a filter is `plus`, the shell's.)
  'more-actions': Ellipsis,
  // The photo kit (Run D, S1.35c-0): a photo that is on its way, and one that cannot be shown (the words say which: the icon never does alone).
  photo: Image,
  'photo-unavailable': ImageOff,
  // The evidence upload's photo mode (Run D, S1.35c-0): take a photo with the camera, choose one from the gallery, take a photo again (each with words beside it).
  camera: Camera,
  gallery: Images,
  retake: RotateCcw,
  // The photo viewer's way of looking closely (Run G2, OB-S1-168): zoom in and out, and turn a quarter to the left or the right (each with words beside it).
  'zoom-in': ZoomIn,
  'zoom-out': ZoomOut,
  'turn-left': RotateCcw,
  'turn-right': RotateCw,
  // The connection banner (Run D, S1.35c-0): the connection is gone and what a person does now is not saved (the words say so: the icon never does alone).
  offline: WifiOff,
} as const satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS;

/** The names, in the order they are listed above, for a test or a showcase that shows every icon there is. */
export const ICON_NAMES = Object.keys(ICONS) as IconName[];
