import { useEditor, EditorContent, Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import DOMPurify from "dompurify";
import Link from "@tiptap/extension-link";
import Image from "@tiptap/extension-image";
import Youtube from "@tiptap/extension-youtube";
import Placeholder from "@tiptap/extension-placeholder";
import { Node } from "@tiptap/core";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import {
  Bold, Italic, Strikethrough, Heading1, Heading2, Heading3,
  List, ListOrdered, Quote, Link2, Image as ImageIcon, Youtube as YoutubeIcon,
  Undo2, Redo2, Film,
} from "lucide-react";

// Generic iframe node (supports Cloudflare Stream, Vimeo, Loom, etc.)
const Iframe = Node.create({
  name: "iframe",
  group: "block",
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      src: { default: null },
      width: { default: "100%" },
      height: { default: "400" },
      allow: { default: "accelerometer; gyroscope; autoplay; encrypted-media; picture-in-picture;" },
      allowfullscreen: { default: "true" },
      frameborder: { default: "0" },
    };
  },
  parseHTML() { return [{ tag: "iframe" }]; },
  renderHTML({ HTMLAttributes }) {
    return ["div", { class: "aspect-video my-3 rounded-lg overflow-hidden bg-black" }, ["iframe", { ...HTMLAttributes, class: "w-full h-full border-0" }]];
  },
});

function normalizeEmbedUrl(input: string): string {
  const url = input.trim();
  // Cloudflare Stream: accept full iframe URL, watch URL, or just the UID
  // Examples:
  //   https://customer-xxx.cloudflarestream.com/<UID>/iframe
  //   https://customer-xxx.cloudflarestream.com/<UID>/watch
  //   <UID> alone (32-hex) -> needs subdomain, can't normalize, return as-is
  if (/cloudflarestream\.com/.test(url)) {
    return url.replace(/\/watch\/?$/, "/iframe").replace(/\/?$/, "");
  }
  return url;
}

interface Props {
  value: string;
  onChange: (html: string) => void;
  editable?: boolean;
  placeholder?: string;
}

function ToolbarBtn({ onClick, active, children, title }: any) {
  return (
    <button
      type="button"
      onMouseDown={(e) => { e.preventDefault(); onClick(); }}
      title={title}
      className={`p-1.5 rounded hover:bg-muted transition-colors ${active ? "bg-muted text-primary" : "text-foreground"}`}
    >
      {children}
    </button>
  );
}

function Toolbar({ editor }: { editor: Editor }) {
  const setLink = () => {
    const prev = editor.getAttributes("link").href;
    const url = window.prompt("URL", prev || "https://");
    if (url === null) return;
    if (url === "") { editor.chain().focus().extendMarkRange("link").unsetLink().run(); return; }
    editor.chain().focus().extendMarkRange("link").setLink({ href: url, target: "_blank" }).run();
  };
  const addImage = () => {
    const url = window.prompt("Image URL");
    if (url) editor.chain().focus().setImage({ src: url }).run();
  };
  const addYoutube = () => {
    const url = window.prompt("YouTube URL");
    if (url) editor.chain().focus().setYoutubeVideo({ src: url, width: 640, height: 360 }).run();
  };
  const addEmbed = () => {
    const url = window.prompt(
      "Paste a Cloudflare Stream iframe URL (or any embed URL).\n\nExample: https://customer-xxxx.cloudflarestream.com/<VIDEO_UID>/iframe"
    );
    if (!url) return;
    const src = normalizeEmbedUrl(url);
    editor.chain().focus().insertContent({ type: "iframe", attrs: { src } }).run();
  };
  return (
    <div className="flex flex-wrap items-center gap-0.5 p-2 border-b bg-card sticky top-0 z-10">
      <ToolbarBtn title="Heading 1" active={editor.isActive("heading", { level: 1 })} onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}><Heading1 className="h-4 w-4" strokeWidth={2.5} /></ToolbarBtn>
      <ToolbarBtn title="Heading 2" active={editor.isActive("heading", { level: 2 })} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}><Heading2 className="h-4 w-4" strokeWidth={2.5} /></ToolbarBtn>
      <ToolbarBtn title="Heading 3" active={editor.isActive("heading", { level: 3 })} onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}><Heading3 className="h-4 w-4" strokeWidth={2.5} /></ToolbarBtn>
      <div className="w-px h-5 bg-border mx-1" />
      <ToolbarBtn title="Bold" active={editor.isActive("bold")} onClick={() => editor.chain().focus().toggleBold().run()}><Bold className="h-4 w-4" strokeWidth={2.5} /></ToolbarBtn>
      <ToolbarBtn title="Italic" active={editor.isActive("italic")} onClick={() => editor.chain().focus().toggleItalic().run()}><Italic className="h-4 w-4" strokeWidth={2.5} /></ToolbarBtn>
      <ToolbarBtn title="Strike" active={editor.isActive("strike")} onClick={() => editor.chain().focus().toggleStrike().run()}><Strikethrough className="h-4 w-4" strokeWidth={2.5} /></ToolbarBtn>
      <div className="w-px h-5 bg-border mx-1" />
      <ToolbarBtn title="Bulleted list" active={editor.isActive("bulletList")} onClick={() => editor.chain().focus().toggleBulletList().run()}><List className="h-4 w-4" strokeWidth={2.5} /></ToolbarBtn>
      <ToolbarBtn title="Numbered list" active={editor.isActive("orderedList")} onClick={() => editor.chain().focus().toggleOrderedList().run()}><ListOrdered className="h-4 w-4" strokeWidth={2.5} /></ToolbarBtn>
      <ToolbarBtn title="Quote" active={editor.isActive("blockquote")} onClick={() => editor.chain().focus().toggleBlockquote().run()}><Quote className="h-4 w-4" strokeWidth={2.5} /></ToolbarBtn>
      <div className="w-px h-5 bg-border mx-1" />
      <ToolbarBtn title="Link" active={editor.isActive("link")} onClick={setLink}><Link2 className="h-4 w-4" strokeWidth={2.5} /></ToolbarBtn>
      <ToolbarBtn title="Image URL" onClick={addImage}><ImageIcon className="h-4 w-4" strokeWidth={2.5} /></ToolbarBtn>
      <ToolbarBtn title="YouTube video" onClick={addYoutube}><YoutubeIcon className="h-4 w-4" strokeWidth={2.5} /></ToolbarBtn>
      <ToolbarBtn title="Embed video (Cloudflare Stream, Vimeo, Loom...)" onClick={addEmbed}><Film className="h-4 w-4" strokeWidth={2.5} /></ToolbarBtn>
      <div className="w-px h-5 bg-border mx-1" />
      <ToolbarBtn title="Undo" onClick={() => editor.chain().focus().undo().run()}><Undo2 className="h-4 w-4" strokeWidth={2.5} /></ToolbarBtn>
      <ToolbarBtn title="Redo" onClick={() => editor.chain().focus().redo().run()}><Redo2 className="h-4 w-4" strokeWidth={2.5} /></ToolbarBtn>
    </div>
  );
}

export function RichTextEditor({ value, onChange, editable = true, placeholder }: Props) {
  const editor = useEditor({
    extensions: [
      StarterKit,
      Link.configure({ openOnClick: !editable, HTMLAttributes: { class: "text-primary underline" } }),
      Image,
      Youtube.configure({ controls: true, nocookie: true, HTMLAttributes: { class: "rounded-lg my-2 max-w-full" } }),
      Iframe,
      Placeholder.configure({ placeholder: placeholder || "Start writing your lesson..." }),
    ],
    content: value || "",
    editable,
    onUpdate: ({ editor }) => onChange(editor.getHTML()),
    editorProps: {
      attributes: {
        class: "prose prose-sm dark:prose-invert max-w-none focus:outline-none min-h-[300px] p-4",
      },
    },
  });

  useEffect(() => {
    if (editor && editable !== editor.isEditable) editor.setEditable(editable);
  }, [editable, editor]);

  useEffect(() => {
    if (editor && value !== editor.getHTML() && !editor.isFocused) {
      editor.commands.setContent(value || "", { emitUpdate: false });
    }
  }, [value, editor]);

  if (!editor) return null;
  return (
    <div className="border rounded-lg overflow-hidden bg-card">
      {editable && <Toolbar editor={editor} />}
      <EditorContent editor={editor} />
    </div>
  );
}

export function RichTextView({ html }: { html: string }) {
  const clean = DOMPurify.sanitize(html || "", {
    ADD_TAGS: ["iframe"],
    ADD_ATTR: ["allow", "allowfullscreen", "frameborder", "src", "width", "height", "target"],
  });
  return (
    <div
      className="prose prose-sm dark:prose-invert max-w-none [&_a]:text-primary [&_iframe]:rounded-lg [&_iframe]:my-2 [&_img]:rounded-lg"
      dangerouslySetInnerHTML={{ __html: clean }}
    />
  );
}