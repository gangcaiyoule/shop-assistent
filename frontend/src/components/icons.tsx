import { forwardRef } from 'react'
import { HugeiconsIcon, type HugeiconsIconProps, type IconSvgElement } from '@hugeicons/react'
import {
  AlertCircleIcon as AlertCircleIconSvg,
  Analytics01Icon as Analytics01IconSvg,
  ArrowDown01Icon as ArrowDown01IconSvg,
  ArrowDown02Icon as ArrowDown02IconSvg,
  ArrowLeft01Icon as ArrowLeft01IconSvg,
  ArrowLeft02Icon as ArrowLeft02IconSvg,
  ArrowReloadHorizontalIcon as ArrowReloadHorizontalIconSvg,
  ArrowRight01Icon as ArrowRight01IconSvg,
  ArrowRight02Icon as ArrowRight02IconSvg,
  ArrowUp01Icon as ArrowUp01IconSvg,
  ArrowUp02Icon as ArrowUp02IconSvg,
  ArrowUpRight02Icon as ArrowUpRight02IconSvg,
  Attachment01Icon as Attachment01IconSvg,
  BubbleChatIcon as BubbleChatIconSvg,
  Calendar03Icon as Calendar03IconSvg,
  CalendarClockIcon as CalendarClockIconSvg,
  Cancel01Icon as Cancel01IconSvg,
  CancelCircleIcon as CancelCircleIconSvg,
  ChartColumnIcon as ChartColumnIconSvg,
  ChartLineData01Icon as ChartLineData01IconSvg,
  CheckmarkCircle02Icon as CheckmarkCircle02IconSvg,
  Clock01Icon as Clock01IconSvg,
  CommandLineIcon as CommandLineIconSvg,
  ComputerIcon as ComputerIconSvg,
  Copy01Icon as Copy01IconSvg,
  Cursor01Icon as Cursor01IconSvg,
  DashboardSquare01Icon as DashboardSquare01IconSvg,
  Delete02Icon as Delete02IconSvg,
  Download01Icon as Download01IconSvg,
  DragDropVerticalIcon as DragDropVerticalIconSvg,
  ExpandIcon as ExpandIconSvg,
  File01Icon as File01IconSvg,
  FileClockIcon as FileClockIconSvg,
  FileEditIcon as FileEditIconSvg,
  FileSearchIcon as FileSearchIconSvg,
  FileSpreadsheetIcon as FileSpreadsheetIconSvg,
  FilterIcon as FilterIconSvg,
  FilterRemoveIcon as FilterRemoveIconSvg,
  FloppyDiskIcon as FloppyDiskIconSvg,
  Folder01Icon as Folder01IconSvg,
  FolderAddIcon as FolderAddIconSvg,
  FolderOpenIcon as FolderOpenIconSvg,
  Globe02Icon as Globe02IconSvg,
  GridViewIcon as GridViewIconSvg,
  HardDriveIcon as HardDriveIconSvg,
  Image02Icon as Image02IconSvg,
  InformationCircleIcon as InformationCircleIconSvg,
  LinkSquare02Icon as LinkSquare02IconSvg,
  Loading03Icon as Loading03IconSvg,
  MoreHorizontalIcon as MoreHorizontalIconSvg,
  Notification02Icon as Notification02IconSvg,
  PanelLeftCloseIcon as PanelLeftCloseIconSvg,
  PanelLeftOpenIcon as PanelLeftOpenIconSvg,
  PanelRightCloseIcon as PanelRightCloseIconSvg,
  PanelRightOpenIcon as PanelRightOpenIconSvg,
  PauseCircleIcon as PauseCircleIconSvg,
  PencilEdit01Icon as PencilEdit01IconSvg,
  PencilEdit02Icon as PencilEdit02IconSvg,
  PlayIcon as PlayIconSvg,
  PlusSignIcon as PlusSignIconSvg,
  PlugSocketIcon as PlugSocketIconSvg,
  Plug01Icon as Plug01IconSvg,
  RotateClockwiseIcon as RotateClockwiseIconSvg,
  Settings04Icon as Settings04IconSvg,
  Shield01Icon as Shield01IconSvg,
  SidebarLeft01Icon as SidebarLeft01IconSvg,
  StopIcon as StopIconSvg,
  Store01Icon as Store01IconSvg,
  Table01Icon as Table01IconSvg,
  Telescope01Icon as Telescope01IconSvg,
  Tick01Icon as Tick01IconSvg,
  TransactionHistoryIcon as TransactionHistoryIconSvg,
} from '@hugeicons/core-free-icons'

export type IconProps = Omit<HugeiconsIconProps, 'icon' | 'altIcon' | 'showAlt'>

// Keep SVG attributes and refs intact for buttons, menus, and state-driven icons.
function createIcon(name: string, icon: IconSvgElement) {
  const Icon = forwardRef<SVGSVGElement, IconProps>((props, ref) => (
    <HugeiconsIcon ref={ref} icon={icon} strokeWidth={1.75} {...props} />
  ))
  Icon.displayName = name
  return Icon
}

// Static imports and pure factories let the bundler discard unused icons.
export const AlertCircle = /* @__PURE__ */ createIcon('AlertCircle', AlertCircleIconSvg)
export const ArrowDown = /* @__PURE__ */ createIcon('ArrowDown', ArrowDown02IconSvg)
export const ArrowLeft = /* @__PURE__ */ createIcon('ArrowLeft', ArrowLeft02IconSvg)
export const ArrowRight = /* @__PURE__ */ createIcon('ArrowRight', ArrowRight02IconSvg)
export const ArrowUp = /* @__PURE__ */ createIcon('ArrowUp', ArrowUp02IconSvg)
export const ArrowUpRight = /* @__PURE__ */ createIcon('ArrowUpRight', ArrowUpRight02IconSvg)
export const Bell = /* @__PURE__ */ createIcon('Bell', Notification02IconSvg)
export const CalendarClock = /* @__PURE__ */ createIcon('CalendarClock', CalendarClockIconSvg)
export const CalendarDays = /* @__PURE__ */ createIcon('CalendarDays', Calendar03IconSvg)
export const ChartBar = /* @__PURE__ */ createIcon('ChartBar', ChartColumnIconSvg)
export const ChartLine = /* @__PURE__ */ createIcon('ChartLine', ChartLineData01IconSvg)
export const ChartNoAxesCombined = /* @__PURE__ */ createIcon('ChartNoAxesCombined', Analytics01IconSvg)
export const Check = /* @__PURE__ */ createIcon('Check', Tick01IconSvg)
export const Expand = /* @__PURE__ */ createIcon('Expand', ExpandIconSvg)
export const CheckCircle2 = /* @__PURE__ */ createIcon('CheckCircle2', CheckmarkCircle02IconSvg)
export const ChevronDown = /* @__PURE__ */ createIcon('ChevronDown', ArrowDown01IconSvg)
export const ChevronLeft = /* @__PURE__ */ createIcon('ChevronLeft', ArrowLeft01IconSvg)
export const ChevronRight = /* @__PURE__ */ createIcon('ChevronRight', ArrowRight01IconSvg)
export const ChevronUp = /* @__PURE__ */ createIcon('ChevronUp', ArrowUp01IconSvg)
export const CircleAlert = /* @__PURE__ */ createIcon('CircleAlert', AlertCircleIconSvg)
export const Clock3 = /* @__PURE__ */ createIcon('Clock3', Clock01IconSvg)
export const Copy = /* @__PURE__ */ createIcon('Copy', Copy01IconSvg)
export const Dashboard = /* @__PURE__ */ createIcon('Dashboard', DashboardSquare01IconSvg)
export const Download = /* @__PURE__ */ createIcon('Download', Download01IconSvg)
export const ExternalLink = /* @__PURE__ */ createIcon('ExternalLink', LinkSquare02IconSvg)
export const FileClock = /* @__PURE__ */ createIcon('FileClock', FileClockIconSvg)
export const FilePenLine = /* @__PURE__ */ createIcon('FilePenLine', FileEditIconSvg)
export const FileSearch = /* @__PURE__ */ createIcon('FileSearch', FileSearchIconSvg)
export const FileSpreadsheet = /* @__PURE__ */ createIcon('FileSpreadsheet', FileSpreadsheetIconSvg)
export const FileText = /* @__PURE__ */ createIcon('FileText', File01IconSvg)
export const Filter = /* @__PURE__ */ createIcon('Filter', FilterIconSvg)
export const FilterX = /* @__PURE__ */ createIcon('FilterX', FilterRemoveIconSvg)
export const Folder = /* @__PURE__ */ createIcon('Folder', Folder01IconSvg)
export const FolderOpen = /* @__PURE__ */ createIcon('FolderOpen', FolderOpenIconSvg)
export const FolderPlus = /* @__PURE__ */ createIcon('FolderPlus', FolderAddIconSvg)
export const Globe = /* @__PURE__ */ createIcon('Globe', Globe02IconSvg)
export const Grid2X2 = /* @__PURE__ */ createIcon('Grid2X2', GridViewIconSvg)
export const GripVertical = /* @__PURE__ */ createIcon('GripVertical', DragDropVerticalIconSvg)
export const HardDrive = /* @__PURE__ */ createIcon('HardDrive', HardDriveIconSvg)
export const History = /* @__PURE__ */ createIcon('History', TransactionHistoryIconSvg)
export const Image = /* @__PURE__ */ createIcon('Image', Image02IconSvg)
export const Info = /* @__PURE__ */ createIcon('Info', InformationCircleIconSvg)
export const LoaderCircle = /* @__PURE__ */ createIcon('LoaderCircle', Loading03IconSvg)
export const MessageCircle = /* @__PURE__ */ createIcon('MessageCircle', BubbleChatIconSvg)
export const Monitor = /* @__PURE__ */ createIcon('Monitor', ComputerIconSvg)
export const MoreHorizontal = /* @__PURE__ */ createIcon('MoreHorizontal', MoreHorizontalIconSvg)
export const MousePointer2 = /* @__PURE__ */ createIcon('MousePointer2', Cursor01IconSvg)
// Hugeicons names the left-panel arrows in the opposite direction to our actions.
export const PanelLeftClose = /* @__PURE__ */ createIcon('PanelLeftClose', PanelLeftOpenIconSvg)
export const PanelLeft = /* @__PURE__ */ createIcon('PanelLeft', SidebarLeft01IconSvg)
export const PanelLeftOpen = /* @__PURE__ */ createIcon('PanelLeftOpen', PanelLeftCloseIconSvg)
export const PanelRightClose = /* @__PURE__ */ createIcon('PanelRightClose', PanelRightCloseIconSvg)
export const PanelRightOpen = /* @__PURE__ */ createIcon('PanelRightOpen', PanelRightOpenIconSvg)
export const Paperclip = /* @__PURE__ */ createIcon('Paperclip', Attachment01IconSvg)
export const PauseCircle = /* @__PURE__ */ createIcon('PauseCircle', PauseCircleIconSvg)
export const Pencil = /* @__PURE__ */ createIcon('Pencil', PencilEdit02IconSvg)
export const Play = /* @__PURE__ */ createIcon('Play', PlayIconSvg)
export const Plus = /* @__PURE__ */ createIcon('Plus', PlusSignIconSvg)
export const Plug = /* @__PURE__ */ createIcon('Plug', PlugSocketIconSvg)
export const Unplug = /* @__PURE__ */ createIcon('Unplug', Plug01IconSvg)
export const RotateCw = /* @__PURE__ */ createIcon('RotateCw', RotateClockwiseIconSvg)
export const RefreshCw = /* @__PURE__ */ createIcon('RefreshCw', ArrowReloadHorizontalIconSvg)
export const Save = /* @__PURE__ */ createIcon('Save', FloppyDiskIconSvg)
export const Shield = /* @__PURE__ */ createIcon('Shield', Shield01IconSvg)
export const SlidersHorizontal = /* @__PURE__ */ createIcon('SlidersHorizontal', Settings04IconSvg)
export const Square = /* @__PURE__ */ createIcon('Square', StopIconSvg)
export const SquarePen = /* @__PURE__ */ createIcon('SquarePen', PencilEdit01IconSvg)
export const Store = /* @__PURE__ */ createIcon('Store', Store01IconSvg)
export const Table2 = /* @__PURE__ */ createIcon('Table2', Table01IconSvg)
export const Telescope = /* @__PURE__ */ createIcon('Telescope', Telescope01IconSvg)
export const Terminal = /* @__PURE__ */ createIcon('Terminal', CommandLineIconSvg)
export const Trash2 = /* @__PURE__ */ createIcon('Trash2', Delete02IconSvg)
export const X = /* @__PURE__ */ createIcon('X', Cancel01IconSvg)
export const XCircle = /* @__PURE__ */ createIcon('XCircle', CancelCircleIconSvg)

// Match the names used by the existing UI primitives.
export {
  ArrowDown as ArrowDownIcon,
  Check as CheckIcon,
  ChevronDown as ChevronDownIcon,
  ChevronLeft as ChevronLeftIcon,
  ChevronRight as ChevronRightIcon,
  ChevronUp as ChevronUpIcon,
  Copy as CopyIcon,
  GripVertical as GripVerticalIcon,
  Image as ImageIcon,
  PanelLeft as PanelLeftIcon,
  X as XIcon,
}
