// The offline console never signs media URLs or loads a reader access session.
export function MediaRenderer({ node }: { node: { mediaType: string } }) {
  return (
    <span className="text-meta text-muted-foreground">
      〔{node.mediaType === 'image' ? '图片' : '视频'} · 仅标记〕
    </span>
  )
}
