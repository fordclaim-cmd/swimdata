import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, RefreshCw, Trash2, CloudUpload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { format, parseISO } from "date-fns";
import {
  isNativeQueueAvailable,
  subscribeNativeQueue,
  flushNativeQueue,
  retryNativeQueueItem,
  discardNativeQueueItem,
  type NativeQueueItem,
} from "@/lib/native-photo-queue";
import { listPhotoOps, drainPhotoOutbox, discardPhotoOp, type PhotoOp } from "@/lib/photo-outbox";
import UploadHealthWidget from "@/components/UploadHealthWidget";

export default function PendingPhotos() {
  const navigate = useNavigate();
  const [nativeItems, setNativeItems] = useState<NativeQueueItem[]>([]);
  const [webItems, setWebItems] = useState<PhotoOp[]>([]);

  useEffect(() => {
    if (isNativeQueueAvailable()) {
      const un = subscribeNativeQueue(setNativeItems);
      return un;
    }
  }, []);

  const refreshWeb = () => { void listPhotoOps().then(setWebItems); };
  useEffect(() => {
    refreshWeb();
    const t = setInterval(refreshWeb, 5000);
    return () => clearInterval(t);
  }, []);

  const total = nativeItems.length + webItems.length;

  const retryAll = async () => {
    void flushNativeQueue();
    await drainPhotoOutbox();
    refreshWeb();
  };

  return (
    <div className="space-y-2 p-4">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="icon" onClick={() => navigate(-1)} aria-label="Back">
          <ArrowLeft className="h-5 w-5" strokeWidth={2.5} />
        </Button>
        <h1 className="text-xl font-bold text-foreground">Pending photos</h1>
        {total > 0 && <Badge variant="secondary">{total}</Badge>}
        <div className="ml-auto">
          <Button size="sm" variant="outline" onClick={retryAll} disabled={total === 0}>
            <RefreshCw className="h-4 w-4 mr-1" strokeWidth={2.5} /> Retry all
          </Button>
        </div>
      </div>

      <UploadHealthWidget hideActions />

      {total === 0 && (
        <Card className="p-8 text-center text-muted-foreground">
          <CloudUpload className="h-8 w-8 mx-auto mb-2 opacity-50" strokeWidth={2.5} />
          All photos are uploaded.
        </Card>
      )}

      {nativeItems.map((item) => (
        <Card key={item.id} className="p-3 space-y-2">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-foreground truncate">
                {item.mediaType === "video" ? "Video" : "Photo"}
                {item.opts.category ? ` — ${item.opts.category}` : ""}
              </p>
              <p className="text-xs text-muted-foreground">
                Taken {format(parseISO(item.capturedAt), "MM/dd/yyyy, h:mm a")}
              </p>
              {!item.opts.locationId && (
                <p className="text-xs text-muted-foreground">Not assigned to a pool yet</p>
              )}
              {item.lastError && <p className="text-xs text-destructive mt-1">{item.lastError}</p>}
            </div>
            <Badge variant={item.status === "error" ? "destructive" : "secondary"}>
              {item.status === "uploading" ? "Uploading" : item.status === "error" ? "Retrying" : "Waiting"}
            </Badge>
          </div>
          {item.status === "uploading" && <Progress value={item.progress ?? 0} className="h-1.5" />}
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => retryNativeQueueItem(item.id)}>
              <RefreshCw className="h-4 w-4 mr-1" strokeWidth={2.5} /> Retry
            </Button>
            <Button size="sm" variant="ghost" onClick={() => discardNativeQueueItem(item.id)}>
              <Trash2 className="h-4 w-4 mr-1" strokeWidth={2.5} /> Discard
            </Button>
          </div>
        </Card>
      ))}

      {webItems.map((op) => (
        <Card key={op.id} className="p-3 space-y-2">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-foreground truncate">
                {op.contentType.startsWith("video/") ? "Video" : "Photo"}
              </p>
              <p className="text-xs text-muted-foreground">
                Queued {format(new Date(op.createdAt), "MM/dd/yyyy, h:mm a")}
              </p>
              {op.lastError && <p className="text-xs text-destructive mt-1">{op.lastError}</p>}
            </div>
            <Badge variant="secondary">Waiting</Badge>
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={retryAll}>
              <RefreshCw className="h-4 w-4 mr-1" strokeWidth={2.5} /> Retry
            </Button>
            <Button size="sm" variant="ghost" onClick={() => discardPhotoOp(op.id).then(refreshWeb)}>
              <Trash2 className="h-4 w-4 mr-1" strokeWidth={2.5} /> Discard
            </Button>
          </div>
        </Card>
      ))}
    </div>
  );
}