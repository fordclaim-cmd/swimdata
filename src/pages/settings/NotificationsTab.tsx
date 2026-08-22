import { useEffect, useState, useMemo, useRef } from "react";
import PhoneInput from "@/components/PhoneInput";
import { useAuth } from "@/hooks/useAuth";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { fetchProfile, AGENT_TYPE_LABELS } from "@/lib/pool-data";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { StorageImage } from "@/components/StorageImage";
import { compressImage } from "@/lib/image-compress";
import {
  CheckCircle2, LogOut, Save, Link2, Unlink, RefreshCw, Users, SlidersHorizontal,
  Bell, DatabaseBackup, UserCircle, Plug, Building2, Palette, Briefcase, Package,
  CreditCard, Receipt, Bot, CircleDot, Plus, Search, X, ChevronLeft, ChevronRight, Upload, Download, Pencil, Trash2,
  History, Eye, ExternalLink, Mail,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import AdminUsersTable from "@/components/admin/AdminUsersTable";
import AdminCustomFields from "@/components/admin/AdminCustomFields";
import AdminImportExport from "@/components/admin/AdminImportExport";
import AdminDuplicateCustomers from "@/components/admin/AdminDuplicateCustomers";
import PhotoCompressionBackfill from "@/components/admin/PhotoCompressionBackfill";
import LocationCoordsBackfill from "@/components/admin/LocationCoordsBackfill";
import AdminAutomations from "@/components/admin/AdminAutomations";
import AdminAuditLog from "@/components/admin/AdminAuditLog";
import AdminEmailLog from "@/components/admin/AdminEmailLog";
import MobileHeader from "@/components/MobileHeader";
import CustomerCombobox from "@/components/CustomerCombobox";
import { useIsMobile } from "@/hooks/use-mobile";
import BrandingTab from "@/pages/settings/BrandingTab";
import ExpenseTrackingTab from "@/pages/settings/ExpenseTrackingTab";


function NotificationsContent() {
  // The notify_new_jobs / notify_missed_routes / notify_route_changes /
  // notify_location_archived preferences have no emission points anywhere in
  // the backend or client, so exposing toggles here would silently do nothing.
  // The controls stay hidden until an emission path is implemented; the row
  // remains in notification_preferences so we don't lose any user-set values.
  return (
    <div className="space-y-6">
      <h2 className="text-xl font-bold text-foreground">Notifications</h2>
      <Card className="border-border">
        <CardContent className="pt-6">
          <p className="text-sm text-muted-foreground">
            In-app notifications are on the roadmap. Payment-related email notifications
            can be configured from the Online payments tab.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

export default NotificationsContent;
