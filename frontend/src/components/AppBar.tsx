import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import AppBar from "@mui/material/AppBar";
import Toolbar from "@mui/material/Toolbar";
import Typography from "@mui/material/Typography";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import Container from "@mui/material/Container";
import Drawer from "@mui/material/Drawer";
import List from "@mui/material/List";
import ListItem from "@mui/material/ListItem";
import ListItemButton from "@mui/material/ListItemButton";
import ListItemText from "@mui/material/ListItemText";
import Box from "@mui/material/Box";
import MenuBookIcon from "@mui/icons-material/MenuBook";
import MenuIcon from "@mui/icons-material/Menu";
import LogoutIcon from "@mui/icons-material/Logout";
import { useAuthStore } from "@/store/auth";
import LanguageSwitcher from "@/components/LanguageSwitcher";

const links = [
  { to: "/", key: "nav.dashboard" },
  { to: "/printers", key: "nav.printers" },
  { to: "/jobs", key: "nav.jobs" },
  { to: "/quotas", key: "nav.quotas" },
  { to: "/alerts", key: "nav.alerts" },
  { to: "/developer-tokens", key: "nav.developerTokens" },
] as const;

export default function AppBarComponent() {
  const theme = useTheme();
  const isDesktop = useMediaQuery(theme.breakpoints.up("md"));
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useTranslation();
  const { user, logout } = useAuthStore();
  const [drawerOpen, setDrawerOpen] = useState(false);

  const handleLogout = () => {
    logout();
    navigate("/login");
  };

  const navLinks = (
    <List>
      {links.map((l) => (
        <ListItem key={l.to} disablePadding>
          <ListItemButton
            component={Link}
            to={l.to}
            selected={location.pathname === l.to}
            onClick={() => setDrawerOpen(false)}
          >
            <ListItemText primary={t(l.key)} />
          </ListItemButton>
        </ListItem>
      ))}
    </List>
  );

  return (
    <>
      <AppBar position="static">
        <Toolbar>
          {!isDesktop && (
            <IconButton
              color="inherit"
              edge="start"
              onClick={() => setDrawerOpen(true)}
              sx={{ mr: 1 }}
              aria-label="menu"
            >
              <MenuIcon />
            </IconButton>
          )}
          <MenuBookIcon sx={{ mr: 1 }} />
          <Typography variant="h6" component="div" sx={{ flexGrow: 0, mr: 3 }}>
            {t("common.appName")}
          </Typography>

          {isDesktop &&
            links.map((l) => (
              <Button
                key={l.to}
                color="inherit"
                component={Link}
                to={l.to}
                sx={{
                  fontWeight: location.pathname === l.to ? "bold" : "normal",
                }}
              >
                {t(l.key)}
              </Button>
            ))}

          <Typography sx={{ flexGrow: 1 }} />

          <LanguageSwitcher />

          {isDesktop && (
            <Button
              color="inherit"
              href="/api/docs/"
              target="_blank"
              rel="noopener noreferrer"
            >
              {t("nav.apiDocs")}
            </Button>
          )}

          {user && (
            <Typography
              variant="body2"
              sx={{
                mr: 2,
                display: { xs: "none", sm: "block" },
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {user.email}
            </Typography>
          )}
          <IconButton color="inherit" onClick={handleLogout} aria-label="logout">
            <LogoutIcon />
          </IconButton>
        </Toolbar>
      </AppBar>

      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        PaperProps={{ sx: { width: 260 } }}
      >
        <Box sx={{ width: 260 }} role="presentation">
          <Typography variant="subtitle1" sx={{ p: 2, pb: 1 }}>
            {t("common.appName")}
          </Typography>
          {navLinks}
        </Box>
      </Drawer>

      <Container maxWidth="xl" sx={{ mt: 3 }} />
    </>
  );
}
