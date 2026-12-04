// Animated icons (D34): Animate UI's Lucide icons, the same drawings as lucide-react, which move
// once when you point at the button they sit in. The few Animate UI hasn't drawn stay still.
// Reduce Motion stops them (MotionConfig in main.tsx).
import { useEffect, useRef, useState, type ComponentType, type SVGProps } from "react";
import { ArrowUp as A1 } from "./arrow-up";
import { CalendarDays as A2 } from "./calendar-days";
import { Check as A3 } from "./check";
import { ChevronDown as A4 } from "./chevron-down";
import { ChevronLeft as A5 } from "./chevron-left";
import { ChevronRight as A6 } from "./chevron-right";
import { Clock as A7 } from "./clock";
import { Copy as A8 } from "./copy";
import { Download as A9 } from "./download";
import { Ellipsis as A10 } from "./ellipsis";
import { FileText as A11 } from "./file-text";
import { Headphones as A12 } from "./headphones";
import { Info as A13 } from "./info";
import { Lock as A14 } from "./lock";
import { MessageCircle as A15 } from "./message-circle";
import { Mic as A16 } from "./mic";
import { PanelLeft as A17 } from "./panel-left";
import { Pause as A18 } from "./pause";
import { Play as A19 } from "./play";
import { Plus as A20 } from "./plus";
import { RefreshCw as A21 } from "./refresh-cw";
import { RotateCcw as A22 } from "./rotate-ccw";
import { RotateCw as A23 } from "./rotate-cw";
import { Search as A24 } from "./search";
import { Settings as A25 } from "./settings";
import { Sparkles as A26 } from "./sparkles";
import { Trash2 as A27 } from "./trash-2";
import { Type as A28 } from "./type";
import { Users as A29 } from "./users";
import { X as A30 } from "./x";
import { CircleCheck as B0 } from "./circle-check";
import { CircleQuestionMark as B1 } from "./circle-question-mark";
import { ExternalLink as B2 } from "./external-link";
import { Flame as B3 } from "./flame";
import { Folder as B4 } from "./folder";
import { Gift as B5 } from "./gift";
import { House as B6 } from "./house";
import { MessageSquareText as B7 } from "./message-square-text";
import { Moon as B8 } from "./moon";
import { NotebookPen as B9 } from "./notebook-pen";
import { ShieldCheck as B10 } from "./shield-check";
import { Sun as B11 } from "./sun";
import { TriangleAlert as B12 } from "./triangle-alert";
import { Zap as B13 } from "./zap";

export { Apple, Bug, Car, Cloud, Cpu, FlagTriangleRight, FolderPlus, Hand, HardDrive, Keyboard, Lamp, LifeBuoy, PawPrint, Plug, Settings2, Shapes, Smile, Square, Volleyball } from "lucide-react";

type Props = Omit<SVGProps<SVGSVGElement>, "ref"> & { size?: number | string; strokeWidth?: number | string };
export type Icon = ComponentType<Props>;

/** What a pointer can rest on: the icon's button, link, tab or label, else the icon itself. */
const HOST = "button, a, label, summary, [role=button], [role=tab], [role=menuitem]";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function onHover(Animated: ComponentType<any>): Icon {
  function Moving(props: Props) {
    const ref = useRef<SVGSVGElement>(null);
    const [on, setOn] = useState(false);
    useEffect(() => {
      const svg = ref.current;
      const host = svg?.closest<HTMLElement>(HOST) ?? svg;
      if (!host) return;
      const start = () => setOn(true), stop = () => setOn(false);
      host.addEventListener("pointerenter", start);
      host.addEventListener("pointerleave", stop);
      return () => { host.removeEventListener("pointerenter", start); host.removeEventListener("pointerleave", stop); };
    }, []);
    return <Animated ref={ref} animate={on} completeOnStop {...props} size={props.size ?? 24} />;
  }
  Moving.displayName = Animated.name;
  return Moving;
}

export const ArrowUp = onHover(A1), CalendarDays = onHover(A2), Check = onHover(A3), ChevronDown = onHover(A4),
  ChevronLeft = onHover(A5), ChevronRight = onHover(A6), Clock = onHover(A7), Copy = onHover(A8), Download = onHover(A9),
  Ellipsis = onHover(A10), FileText = onHover(A11), Headphones = onHover(A12), Info = onHover(A13), Lock = onHover(A14),
  MessageCircle = onHover(A15), Mic = onHover(A16), PanelLeft = onHover(A17), Pause = onHover(A18), Play = onHover(A19),
  Plus = onHover(A20), RefreshCw = onHover(A21), RotateCcw = onHover(A22), RotateCw = onHover(A23), Search = onHover(A24),
  Settings = onHover(A25), Sparkles = onHover(A26), Trash2 = onHover(A27), Type = onHover(A28), Users = onHover(A29),
  X = onHover(A30);
export const CircleCheck = onHover(B0), CircleQuestionMark = onHover(B1), ExternalLink = onHover(B2), Flame = onHover(B3), Folder = onHover(B4), Gift = onHover(B5), House = onHover(B6), MessageSquareText = onHover(B7), Moon = onHover(B8), NotebookPen = onHover(B9), ShieldCheck = onHover(B10), Sun = onHover(B11), TriangleAlert = onHover(B12), Zap = onHover(B13);
