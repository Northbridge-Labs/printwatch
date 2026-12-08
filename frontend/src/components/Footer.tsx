import Box from "@mui/material/Box";
import Container from "@mui/material/Container";
import DevLogo from "@/components/DevLogo";

/** Global footer shown on every page. */
export default function Footer() {
  return (
    <Box component="footer" sx={{ py: 3, mt: "auto" }}>
      <Container maxWidth="xl">
        <DevLogo />
      </Container>
    </Box>
  );
}
