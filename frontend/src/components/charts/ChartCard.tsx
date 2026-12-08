import type { ReactNode } from "react";
import Card from "@mui/material/Card";
import CardContent from "@mui/material/CardContent";
import Typography from "@mui/material/Typography";
import Skeleton from "@mui/material/Skeleton";
import Box from "@mui/material/Box";

interface ChartCardProps {
  title: string;
  height?: number;
  isLoading?: boolean;
  isEmpty?: boolean;
  noDataLabel: string;
  children?: ReactNode;
}

/** Shared card shell for dashboard charts: title, loading skeleton, empty state. */
export default function ChartCard({
  title,
  height = 320,
  isLoading = false,
  isEmpty = false,
  noDataLabel,
  children,
}: ChartCardProps) {
  return (
    <Card sx={{ height: "100%" }}>
      <CardContent>
        <Typography variant="h6" mb={1}>
          {title}
        </Typography>
        {isLoading ? (
          <Skeleton variant="rectangular" width="100%" height={height} />
        ) : isEmpty ? (
          <Box
            sx={{
              height,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Typography color="text.secondary">{noDataLabel}</Typography>
          </Box>
        ) : (
          children
        )}
      </CardContent>
    </Card>
  );
}
