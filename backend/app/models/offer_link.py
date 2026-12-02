from datetime import datetime, timezone
from app import db


class OfferLink(db.Model):
    __tablename__ = "offer_links"

    id = db.Column(db.Integer, primary_key=True)
    offer_code_id = db.Column(
        db.Integer, db.ForeignKey("offer_codes.id", ondelete="CASCADE"), nullable=False
    )
    service_slug = db.Column(db.String(255), nullable=False)
    option_slug = db.Column(db.String(255))
    sub_slug = db.Column(db.String(255))
    headline = db.Column(db.String(150))
    image_path = db.Column(db.String(255))
    show_popup = db.Column(db.Boolean, nullable=False, default=False)
    popup_start = db.Column(db.DateTime(timezone=True))
    popup_end = db.Column(db.DateTime(timezone=True))
    is_active = db.Column(db.Boolean, nullable=False, default=True)
    created_at = db.Column(
        db.DateTime(timezone=True), nullable=False,
        default=lambda: datetime.now(timezone.utc),
    )

    offer_code = db.relationship("OfferCode", lazy=True)

    @property
    def link(self):
        # /book/<direction>/<service>[/<option>[/<sub-service>]]?offer=CODE
        from app.models.service_type import ServiceType
        service = ServiceType.query.filter_by(slug=self.service_slug).first()
        direction = "india-to-usa" if service and service.route_direction == "IN_TO_US" else "usa-to-india"
        parts = [direction, self.service_slug]
        if self.option_slug:
            parts.append(self.option_slug)
            if self.sub_slug:
                parts.append(self.sub_slug)
        return f"/book/{'/'.join(parts)}?offer={self.offer_code.code}"

    def to_dict(self):
        return {
            "id": self.id,
            "offer_code_id": self.offer_code_id,
            "code": self.offer_code.code if self.offer_code else None,
            "discount_percent": float(self.offer_code.discount_percent) if self.offer_code else None,
            "service_slug": self.service_slug,
            "option_slug": self.option_slug,
            "sub_slug": self.sub_slug,
            "headline": self.headline,
            "image_url": self.image_path,
            "show_popup": self.show_popup,
            "popup_start": self.popup_start.isoformat() if self.popup_start else None,
            "popup_end": self.popup_end.isoformat() if self.popup_end else None,
            "is_active": self.is_active,
            "link": self.link if self.offer_code else None,
        }