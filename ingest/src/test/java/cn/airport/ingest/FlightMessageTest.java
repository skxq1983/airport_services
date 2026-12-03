package cn.airport.ingest;

import static org.junit.jupiter.api.Assertions.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;

class FlightMessageTest {
    @Test void reviewsRequireAnIdentifiedLocalFlightAndConsistentAirport() {
        assertNull(FlightStore.reviewAirport(null,"SIM"));
        assertNull(FlightStore.reviewAirport("SIM","OTH"));
        assertEquals("SIM",FlightStore.reviewAirport("SIM",null));
        assertEquals("SIM",FlightStore.reviewAirport("SIM","SIM"));
    }

    @Test void examplesConformToThePublishedSimulationSchema() throws Exception {
        var factory=javax.xml.validation.SchemaFactory.newInstance(javax.xml.XMLConstants.W3C_XML_SCHEMA_NS_URI);
        factory.setProperty(javax.xml.XMLConstants.ACCESS_EXTERNAL_SCHEMA,"");
        var validator=factory.newSchema(Path.of("examples/simulation-v1.xsd").toFile()).newValidator();
        for (String name : new String[]{"flight.xml","flight-delay.xml"})
            validator.validate(new javax.xml.transform.stream.StreamSource(Path.of("examples",name).toFile()));
    }

    @Test void snapshotAndPatchUseUtcWithoutChangingOperatingDay() throws Exception {
        var flight=FlightMessage.parse(Files.readAllBytes(Path.of("examples/flight.xml")));
        assertEquals("2026-12-03",flight.fields().get("OperationDate"));
        assertEquals("2026-12-03T09:45",flight.fields().get("ScheduledAt"));
        var patch=FlightMessage.parse(Files.readAllBytes(Path.of("examples/flight-delay.xml")));
        assertTrue(patch.patch());
        assertEquals("2026-12-03T10:00",patch.fields().get("EstimatedAt"));
        assertFalse(patch.fields().containsKey("Stand"));
    }

    @Test void unknownFieldsMissingTimezoneAndRepeatedElementsDoNotBecomeFlights() throws Exception {
        String xml=Files.readString(Path.of("examples/flight.xml"));
        for (String bad : new String[]{xml.replace("2026-12-03T09:45:00Z","2026-12-03T09:45:00"),
                xml.replace("</Stand>","</Stand><Stand>X02</Stand>"),
                xml.replace("<Status>SCHEDULED</Status>","<Code>NEW</Code>"),
                xml.replace("simulation:1","simulation:9")}) {
            assertThrows(IllegalArgumentException.class,()->FlightMessage.parse(bad.getBytes(StandardCharsets.UTF_8)));
        }
    }

    @Test void externalDeclarationsAreNeverResolved() {
        String xml="<!DOCTYPE f SYSTEM 'file:///not-an-input'><f/>";
        assertThrows(IllegalArgumentException.class,()->FlightMessage.parse(xml.getBytes(StandardCharsets.UTF_8)));
    }
}
